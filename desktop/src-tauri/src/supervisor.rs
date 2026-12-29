//! Core process supervisor: sidecar resolution, serialized start/stop/apply,
//! preflight checks, health gating, graceful stdin shutdown, crash recovery
//! and Job Object lifetime binding.

use crate::config::{self, ActiveExit, AppPaths, Settings};
use serde::Serialize;
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static INSTANCE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Serialize, Debug)]
pub struct CoreStatus {
    pub phase: String,
    pub message: String,
    pub instance_id: u64,
    pub config_version: u64,
    pub mode: String,
    pub bond_running: bool,
    pub cache_running: bool,
    pub pid_bond: Option<u32>,
    pub pid_cache: Option<u32>,
    pub effective_exits: Vec<String>,
    pub started_at: Option<u64>,
    pub user_stopped: bool,
}

impl Default for CoreStatus {
    fn default() -> Self {
        CoreStatus {
            phase: "stopped".into(),
            message: String::new(),
            instance_id: 0,
            config_version: 0,
            mode: "off".into(),
            bond_running: false,
            cache_running: false,
            pid_bond: None,
            pid_cache: None,
            effective_exits: Vec::new(),
            started_at: None,
            user_stopped: false,
        }
    }
}

struct ChildCore {
    child: Child,
    #[cfg(windows)]
    _job: Option<crate::winutil::Job>,
}

struct Inner {
    phase: String,
    message: String,
    instance_id: u64,
    config_version: u64,
    mode: String,
    bond: Option<ChildCore>,
    cache: Option<ChildCore>,
    running_settings: Option<Settings>,
    running_exits: Vec<ActiveExit>,
    started_at: Option<u64>,
    user_stopped: bool,
    crash_bond: VecDeque<Instant>,
    crash_cache: VecDeque<Instant>,
}

impl Inner {
    fn status(&self) -> CoreStatus {
        CoreStatus {
            phase: self.phase.clone(),
            message: self.message.clone(),
            instance_id: self.instance_id,
            config_version: self.config_version,
            mode: self.mode.clone(),
            bond_running: self.bond.is_some(),
            cache_running: self.cache.is_some(),
            pid_bond: self.bond.as_ref().map(|c| c.child.id()),
            pid_cache: self.cache.as_ref().map(|c| c.child.id()),
            effective_exits: self
                .running_exits
                .iter()
                .map(|e| format!("P{}:{} ({})", e.slot, e.label, e.socks))
                .collect(),
            started_at: self.started_at,
            user_stopped: self.user_stopped,
        }
    }
}

pub struct Supervisor {
    pub paths: AppPaths,
    inner: Mutex<Inner>,
    pub bond_exe: PathBuf,
    pub cache_exe: PathBuf,
    pub app: Mutex<Option<tauri::AppHandle>>,
}

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Resolves a sidecar next to the current executable only: never the working
/// directory and never PATH. Tauri places external binaries beside the main
/// program (bundled name) or in `target/<profile>` with the target-triple
/// suffix during development.
fn resolve_sidecar(base: &str) -> Option<PathBuf> {
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let names = [
        format!("{base}.exe"),
        format!("{base}-x86_64-pc-windows-gnu.exe"),
        format!("{base}-x86_64-pc-windows-msvc.exe"),
    ];
    for n in names {
        let p = exe_dir.join(&n);
        if p.is_file() {
            return Some(p);
        }
    }
    let alt = exe_dir.join("binaries").join(format!("{base}-x86_64-pc-windows-gnu.exe"));
    if alt.is_file() {
        return Some(alt);
    }
    None
}

/// Shared loopback-only HTTP client. Reused for health checks and status
/// polls; `.no_proxy()` guarantees local requests never traverse a system or
/// Clash proxy. Timeouts are applied per request so short health probes do not
/// permanently shorten status reads.
pub fn local_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_millis(350))
            .timeout(Duration::from_millis(1500))
            .pool_max_idle_per_host(4)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Bounded local HTTP GET (reqwest, no proxy, total timeout + response size
/// limit). Returns (status, body) only for successful transport + size checks.
pub fn http_get_local_limited(port: u16, path: &str, timeout_ms: u64, max_bytes: usize) -> Option<(u16, String)> {
    let url = format!("http://127.0.0.1:{}{}", port, path);
    let client = local_http_client();
    tauri::async_runtime::block_on(async move {
        let resp = client
            .get(&url)
            .timeout(Duration::from_millis(timeout_ms.clamp(150, 5000)))
            .header("Accept", "application/json")
            .send()
            .await
            .ok()?;
        let status = resp.status().as_u16();
        if let Some(len) = resp.content_length() {
            if len as usize > max_bytes {
                return None;
            }
        }
        let body = resp.bytes().await.ok()?;
        if body.len() > max_bytes {
            return None;
        }
        Some((status, String::from_utf8_lossy(&body).into_owned()))
    })
}

/// Minimal local HTTP/1.1 GET used for core health/status polling. Localhost
/// only, bounded timeouts, never goes through a system proxy.
pub fn http_get_local(port: u16, path: &str, timeout_ms: u64) -> Option<(u16, String)> {
    http_get_local_limited(port, path, timeout_ms, 2 * 1024 * 1024)
}

pub fn port_is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn parse_hostport(s: &str) -> Option<SocketAddr> {
    let (h, p) = s.rsplit_once(':')?;
    let port: u16 = p.parse().ok()?;
    let host = if h == "localhost" { "127.0.0.1" } else { h };
    let ip: std::net::IpAddr = host.parse().ok()?;
    Some(SocketAddr::new(ip, port))
}

fn tcp_reachable(addr: &str) -> bool {
    match parse_hostport(addr) {
        Some(sa) => TcpStream::connect_timeout(&sa, Duration::from_millis(500)).is_ok(),
        None => false,
    }
}

const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
const LOG_MAX_FILES: usize = 3;

struct RollingLog {
    path: PathBuf,
    file: fs::File,
    size: u64,
}

impl RollingLog {
    fn open(path: PathBuf) -> std::io::Result<Self> {
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(RollingLog { path, file, size })
    }

    fn rotate(&mut self) -> std::io::Result<()> {
        // Keep at most 3 files: base, .1, .2. Drop the oldest first.
        let base = self.path.clone();
        let p1 = PathBuf::from(format!("{}.1", base.display()));
        let p2 = PathBuf::from(format!("{}.2", base.display()));
        let _ = fs::remove_file(&p2);
        if p1.exists() {
            let _ = fs::rename(&p1, &p2);
        }
        if base.exists() {
            let _ = fs::rename(&base, &p1);
        }
        self.file = OpenOptions::new().create(true).append(true).open(&base)?;
        self.size = 0;
        Ok(())
    }

    fn write_chunk(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        if self.size > 0 && self.size.saturating_add(data.len() as u64) > LOG_MAX_BYTES {
            let _ = self.rotate();
        }
        if data.len() as u64 > LOG_MAX_BYTES {
            let start = data.len() - LOG_MAX_BYTES as usize;
            let _ = self.file.write_all(&data[start..]);
            self.size = LOG_MAX_BYTES;
        } else {
            if self.file.write_all(data).is_ok() {
                self.size = self.size.saturating_add(data.len() as u64);
            }
        }
        let _ = self.file.flush();
    }
}

/// Redacts query strings, bearer tokens and common credential key/value pairs
/// before log bytes touch disk. Core logs are already sanitized; this is a
/// desktop-side defense-in-depth layer.
fn redact_log_line(line: &str) -> String {
    let mut out = line.to_string();
    // 1) URL query strings: http(s)://host/path?secret... -> ?[redacted]
    for scheme in ["http://", "https://"] {
        let mut from = 0usize;
        while let Some(i) = out[from..].find(scheme) {
            let abs = from + i;
            if let Some(q_rel) = out[abs..].find('?') {
                let q = abs + q_rel;
                let end_rel = out[q..]
                    .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | '}'))
                    .unwrap_or(out.len() - q);
                if end_rel > 1 {
                    out.replace_range(q..q + end_rel, "?[redacted]");
                }
                from = q + 11;
            } else {
                from = abs + scheme.len();
            }
            if from >= out.len() {
                break;
            }
        }
    }
    // 2) key=value / key: value fragments for credential-like keys.
    let lower = out.to_ascii_lowercase();
    let mut redactions: Vec<(usize, usize)> = Vec::new();
    for key in ["token", "cookie", "secret", "password", "authorization", "x-emby-token"] {
        let mut from = 0usize;
        while let Some(i) = lower[from..].find(key) {
            let k = from + i;
            let after_key = k + key.len();
            // find separator '=' or ':' within next 4 chars
            let sep = out[after_key..]
                .char_indices()
                .take(4)
                .find(|(_, c)| *c == '=' || *c == ':')
                .map(|(idx, c)| (after_key + idx, c));
            if let Some((sep_idx, _)) = sep {
                let mut vs = sep_idx + 1;
                while vs < out.len() && out.as_bytes()[vs].is_ascii_whitespace() {
                    vs += 1;
                }
                let mut ve = vs;
                while ve < out.len() {
                    let c = out.as_bytes()[ve];
                    if c.is_ascii_whitespace() || matches!(c, b'&' | b',' | b'"' | b'\'' | b'}' | b']' | b';') {
                        break;
                    }
                    ve += 1;
                }
                if ve > vs && !out[vs..ve].starts_with("[redacted]") {
                    redactions.push((vs, ve));
                }
            }
            from = after_key;
            if from >= lower.len() {
                break;
            }
        }
    }
    redactions.sort_by(|a, b| b.0.cmp(&a.0));
    for (s, e) in redactions {
        if s < e && e <= out.len() {
            out.replace_range(s..e, "[redacted]");
        }
    }
    out
}

fn spawn_log_pump<R: Read + Send + 'static>(mut reader: R, path: PathBuf) {
    std::thread::spawn(move || {
        let Ok(mut log) = RollingLog::open(path) else { return };
        let mut pending: Vec<u8> = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    while let Some(pos) = pending.iter().position(|b| *b == b'\n') {
                        let line_bytes: Vec<u8> = pending.drain(..=pos).collect();
                        let line = String::from_utf8_lossy(&line_bytes);
                        let clean = redact_log_line(line.trim_end_matches(['\r', '\n']));
                        log.write_chunk(format!("{}\n", clean).as_bytes());
                    }
                    if pending.len() > 64 * 1024 {
                        let line = String::from_utf8_lossy(&pending);
                        let clean = redact_log_line(&line);
                        pending.clear();
                        log.write_chunk(format!("{}\n", clean).as_bytes());
                    }
                }
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            let line = String::from_utf8_lossy(&pending);
            let clean = redact_log_line(line.trim_end_matches(['\r', '\n']));
            log.write_chunk(format!("{}\n", clean).as_bytes());
        }
    });
}

fn log_tail(path: &PathBuf, max_chars: usize) -> String {
    let Ok(bytes) = fs::read(path) else { return String::new() };
    let start = bytes.len().saturating_sub(1200);
    let text = String::from_utf8_lossy(&bytes[start..]).into_owned();
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = lines.iter().rev().take(2).cloned().collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
    let clean: String = tail.chars().filter(|c| !c.is_control()).collect();
    if clean.chars().count() > max_chars {
        clean.chars().take(max_chars).collect()
    } else {
        clean
    }
}

impl Supervisor {
    pub fn new(paths: AppPaths) -> Arc<Self> {
        let bond_exe = resolve_sidecar("embybond").unwrap_or_else(|| PathBuf::from("embybond.exe"));
        let cache_exe = resolve_sidecar("ebcache").unwrap_or_else(|| PathBuf::from("ebcache.exe"));
        let sup = Arc::new(Supervisor {
            paths,
            inner: Mutex::new(Inner {
                phase: "stopped".into(),
                message: String::new(),
                instance_id: 0,
                config_version: 0,
                mode: "off".into(),
                bond: None,
                cache: None,
                running_settings: None,
                running_exits: Vec::new(),
                started_at: None,
                user_stopped: false,
                crash_bond: VecDeque::new(),
                crash_cache: VecDeque::new(),
            }),
            bond_exe,
            cache_exe,
            app: Mutex::new(None),
        });
        sup.clone()
    }

    pub fn attach_app(&self, app: tauri::AppHandle) {
        *self.app.lock().unwrap_or_else(|e| e.into_inner()) = Some(app);
    }

    pub fn emit_state(&self) {
        let st = self.status();
        let guard = self.app.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(app) = guard.as_ref() {
            use tauri::Emitter;
            let _ = app.emit("core-state", &st);
        }
    }

    pub fn status(&self) -> CoreStatus {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).status()
    }

    /// Starts the crash watchdog thread (once, at app setup).
    pub fn spawn_watchdog(self: &Arc<Self>) {
        let sup = self.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(900));
            sup.watchdog_tick();
        });
    }

    fn watchdog_tick(&self) {
        let mut restart_needed: Option<(&'static str, Option<i32>)> = None;
        let mut fatal: Option<String> = None;
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.user_stopped || !(inner.phase == "ready" || inner.phase == "degraded") {
                return;
            }
            if inner.running_settings.is_none() {
                return;
            }
            let mut bond_exit: Option<Option<i32>> = None;
            let mut cache_exit: Option<Option<i32>> = None;
            if let Some(b) = inner.bond.as_mut() {
                if let Ok(Some(st)) = b.child.try_wait() {
                    bond_exit = Some(st.code());
                }
            }
            if let Some(c) = inner.cache.as_mut() {
                if let Ok(Some(st)) = c.child.try_wait() {
                    cache_exit = Some(st.code());
                }
            }
            if bond_exit.is_none() && cache_exit.is_none() {
                return;
            }
            let (which, code) = if let Some(c) = bond_exit { ("EmbyBond", c) } else { ("EBCache", cache_exit.unwrap_or(None)) };
            let now = Instant::now();
            let q = if which == "EmbyBond" { &mut inner.crash_bond } else { &mut inner.crash_cache };
            while let Some(t) = q.front() {
                if now.duration_since(*t) > Duration::from_secs(60) {
                    q.pop_front();
                } else {
                    break;
                }
            }
            q.push_back(now);
            let crashes = q.len();
            // Ensure the dead child (and its handle) is not kept around.
            if which == "EmbyBond" { inner.bond = None; } else { inner.cache = None; }
            if crashes > 2 {
                fatal = Some(format!("{} 异常退出（退出码 {}），60 秒内已连续退出 {} 次，已停止自动恢复", which, code.map(|c| c.to_string()).unwrap_or_else(|| "?".into()), crashes));
            } else {
                restart_needed = Some((which, code));
            }
        }
        if let Some(msg) = fatal {
            self.stop_children_inner();
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.phase = "failed".into();
            inner.message = msg;
            inner.started_at = None;
            drop(inner);
            self.emit_state();
            return;
        }
        if let Some((which, code)) = restart_needed {
            let settings = { self.inner.lock().unwrap_or_else(|e| e.into_inner()).running_settings.clone() };
            if let Some(settings) = settings {
                // Stop the remaining child first (its upstream vanished).
                self.stop_children_inner();
                let version = self.inner.lock().unwrap_or_else(|e| e.into_inner()).config_version;
                let res = self.start_locked(&settings, version, false, false, Some(format!("{} 异常退出（退出码 {}），已自动重启", which, code.map(|c| c.to_string()).unwrap_or_else(|| "?".into()))));
                let _ = res;
            }
        }
    }

    fn stop_children_inner(&self) {
        let (cache, bond) = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (inner.cache.take(), inner.bond.take())
        };
        if let Some(mut c) = cache {
            shutdown_child(&mut c, "ebcache");
        }
        if let Some(mut b) = bond {
            shutdown_child(&mut b, "embybond");
        }
    }

    /// Manual stop requested by the user (cancels crash recovery).
    pub fn stop(&self) -> CoreStatus {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.user_stopped = true;
        let cache = inner.cache.take();
        let bond = inner.bond.take();
        drop(inner);
        if let Some(mut c) = cache {
            shutdown_child(&mut c, "ebcache");
        }
        if let Some(mut b) = bond {
            shutdown_child(&mut b, "embybond");
        }
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.phase = "stopped".into();
        inner.message = "已手动停止；本地播放器地址暂不可用".into();
        inner.mode = "off".into();
        inner.instance_id = INSTANCE_SEQ.fetch_add(1, Ordering::SeqCst);
        inner.started_at = None;
        inner.running_exits.clear();
        let st = inner.status();
        drop(inner);
        self.emit_state();
        st
    }

    /// Graceful cleanup used on application exit.
    pub fn shutdown_for_exit(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.user_stopped = true;
        let cache = inner.cache.take();
        let bond = inner.bond.take();
        drop(inner);
        if let Some(mut c) = cache {
            shutdown_child(&mut c, "ebcache");
        }
        if let Some(mut b) = bond {
            shutdown_child(&mut b, "embybond");
        }
    }

    /// Applies a new (validated) configuration: stops old cores (cache first),
    /// writes runtime configs, starts new cores. On failure, stops partial
    /// children and restores the previous configuration once.
    pub fn apply(&self, settings: &Settings, config_version: u64) -> Result<CoreStatus, String> {
        let (prev_settings, prev_exits) = {
            let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (inner.running_settings.clone(), inner.running_exits.clone())
        };
        // Stop existing pipeline first (Cache -> Bond), keeping last-good config files.
        self.stop_children_locked();

        let res = self.start_locked(settings, config_version, true, true, None);
        match res {
            Ok(st) => Ok(st),
            Err(err) => {
                // Cleanup any partially started children of the failed attempt.
                self.stop_children_locked();
                if let Some(prev) = prev_settings {
                    if prev.mode != config::MODE_OFF {
                        // Restore previous runtime files from last-good copies and restart once.
                        let _ = fs::copy(self.paths.bond_lastgood(), self.paths.bond_config());
                        let _ = fs::copy(self.paths.cache_lastgood(), self.paths.cache_config());
                        let prev_ver = config_version.saturating_sub(1);
                        let rollback = self.start_locked(&prev, prev_ver, true, true, Some(format!("新配置启动失败（{}），已恢复上一份可用配置", err)));
                        if rollback.is_ok() {
                            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                            inner.running_exits = prev_exits;
                            drop(inner);
                            self.emit_state();
                            return Err(err);
                        }
                        let rb_err = rollback.err().unwrap_or_default();
                        let msg = format!("新配置启动失败（{}），且恢复上一份配置也失败（{}）；服务已停止", err, rb_err);
                        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                        inner.phase = "failed".into();
                        inner.message = msg.clone();
                        inner.mode = prev.mode.clone();
                        inner.running_settings = None;
                        inner.started_at = None;
                        drop(inner);
                        self.emit_state();
                        return Err(msg);
                    }
                }
                let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                inner.phase = "failed".into();
                inner.message = err.clone();
                inner.started_at = None;
                drop(inner);
                self.emit_state();
                Err(err)
            }
        }
    }

    fn stop_children_locked(&self) {
        let (cache, bond) = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (inner.cache.take(), inner.bond.take())
        };
        if let Some(mut c) = cache {
            shutdown_child(&mut c, "ebcache");
        }
        if let Some(mut b) = bond {
            shutdown_child(&mut b, "embybond");
        }
    }

    #[allow(dead_code)]
    fn set_phase(&self, phase: &str, message: String, mode: &str) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.phase = phase.to_string();
        inner.message = message;
        inner.mode = mode.to_string();
        if phase == "starting" {
            inner.instance_id = INSTANCE_SEQ.fetch_add(1, Ordering::SeqCst);
            inner.started_at = None;
        }
        drop(inner);
        self.emit_state();
    }

    fn start_locked(
        &self,
        settings: &Settings,
        config_version: u64,
        reset_crash: bool,
        emit: bool,
        prefix_message: Option<String>,
    ) -> Result<CoreStatus, String> {
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.phase = "starting".into();
            inner.message = prefix_message.clone().unwrap_or_default();
            inner.instance_id = INSTANCE_SEQ.fetch_add(1, Ordering::SeqCst);
            inner.config_version = config_version;
            inner.mode = settings.mode.clone();
            inner.started_at = None;
            inner.user_stopped = false;
            if reset_crash {
                inner.crash_bond.clear();
                inner.crash_cache.clear();
            }
        }
        if emit {
            self.emit_state();
        }
        let fail = |msg: String| -> String {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.phase = "failed".into();
            inner.message = msg.clone();
            inner.started_at = None;
            drop(inner);
            self.emit_state();
            msg
        };

        if settings.mode == config::MODE_OFF {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.phase = "stopped".into();
            inner.message = "已关闭聚合与缓存：本地播放器地址不可用，Emby 需改用原地址访问".into();
            inner.mode = config::MODE_OFF.into();
            inner.running_settings = Some(settings.clone());
            inner.running_exits.clear();
            inner.started_at = None;
            let st = inner.status();
            drop(inner);
            self.emit_state();
            return Ok(st);
        }

        let needs_bond = settings.needs_bond();
        let needs_cache = settings.needs_cache();
        // v1.2.0 unified player entry: all enabled modes expose 127.0.0.1:18096.
        //   aggregate only : EmbyBond -> 18096, EBCache not started
        //   cache only     : EBCache   -> 18096, EmbyBond not started
        //   aggregate+cache: EBCache   -> 18096, EmbyBond -> 18098 (private)
        let bond_port = if settings.mode == config::MODE_AGG_ONLY { config::LOCAL_PORT } else { config::BOND_PORT };
        let bond_listen = if settings.mode == config::MODE_AGG_ONLY { config::LOCAL_LISTEN } else { config::BOND_LISTEN };
        let cache_listen = config::LOCAL_LISTEN;

        // 1. Port preflight: never mistake another process for our core.
        if needs_cache && !port_is_free(config::LOCAL_PORT) {
            return Err(fail(format!("本地端口 {} 已被其他程序占用，未启动缓存核心。请关闭占用程序后重试", config::LOCAL_PORT)));
        }
        if needs_bond && !port_is_free(bond_port) {
            return Err(fail(format!("本地端口 {} 已被其他程序占用，未启动聚合核心。请关闭占用程序后重试", bond_port)));
        }

        // 2. Exit preflight (aggregate modes): keep only the contiguous
        //    reachable prefix starting from P1.
        let mut exits: Vec<ActiveExit> = if needs_bond { config::active_exits(settings) } else { Vec::new() };
        let had_prefix = prefix_message.is_some();
        let mut warn = prefix_message.unwrap_or_default();
        if needs_bond {
            let mut reachable = 0usize;
            for e in &exits {
                if tcp_reachable(&e.socks) {
                    reachable += 1;
                } else {
                    break;
                }
            }
            if reachable == 0 {
                let first = exits.first().map(|e| e.socks.clone()).unwrap_or_default();
                return Err(fail(format!(
                    "P1 入口 {} 不可达：请确认 Clash 正在运行、扩展脚本已应用且所选节点可用（已暂停聚合）",
                    first
                )));
            }
            if reachable < exits.len() {
                let skipped = exits[reachable].slot;
                warn = format!("P{} 入口不可达，仅使用 P1–P{}（{}）", skipped, reachable, if had_prefix { "已在重启后保留前面可用线路" } else { "请检查节点或重排线路" });
                exits.truncate(reachable);
            }
        }

        // 3. Write runtime configs atomically (keeps last-good copy).
        let cache_upstream = if settings.mode == config::MODE_AGG_CACHE {
            format!("http://{}", config::BOND_LISTEN)
        } else {
            settings.emby_url.clone()
        };
        config::write_runtime_configs(settings, &self.paths, &exits, bond_listen, &cache_upstream, cache_listen)
            .map_err(|e| fail(format!("写入运行配置失败：{}", e)))?;

        // 4. Bond config pre-check via the core's own -check.
        if needs_bond {
            match Command::new(&self.bond_exe)
                .arg("-config")
                .arg(self.paths.bond_config())
                .arg("-check")
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .output()
            {
                Ok(out) if out.status.success() => {}
                Ok(out) => {
                    let se = String::from_utf8_lossy(&out.stderr).trim().chars().take(300).collect::<String>();
                    return Err(fail(format!("EmbyBond 配置校验未通过：{}", if se.is_empty() { "未知错误".into() } else { se })));
                }
                Err(e) => return Err(fail(format!("无法运行 EmbyBond 核心（{}）：{}", self.bond_exe.display(), e))),
            }
        }

        // 5. Start Bond (and gate on health).
        let mut bond_child: Option<ChildCore> = None;
        let mut cache_child: Option<ChildCore> = None;

        let spawn_child = |exe: &PathBuf, args: &[&str], log_path: PathBuf, name: &str| -> Result<ChildCore, String> {
            let mut cmd = Command::new(exe);
            cmd.args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW);
            let mut child = cmd.spawn().map_err(|er| format!("无法启动 {} 核心（{}）：{}", name, exe.display(), er))?;
            if let Some(out) = child.stdout.take() {
                spawn_log_pump(out, log_path.clone());
            }
            if let Some(errp) = child.stderr.take() {
                spawn_log_pump(errp, log_path.clone());
            }
            #[cfg(windows)]
            let job = {
                let job = crate::winutil::Job::new();
                if let Some(j) = &job {
                    let _ = j.assign(child.as_raw_handle() as *mut core::ffi::c_void);
                }
                job
            };
            Ok(ChildCore {
                child,
                #[cfg(windows)]
                _job: job,
            })
        };

        let health_wait = |core: &mut ChildCore, port: u16, path: &str, log_path: &PathBuf, name: &str, timeout: Duration| -> Result<(), String> {
            let start = Instant::now();
            loop {
                if let Ok(Some(st)) = core.child.try_wait() {
                    let tail = log_tail(log_path, 180);
                    return Err(format!("{} 核心提前退出（退出码 {}）{}", name, st.code().map(|c| c.to_string()).unwrap_or_else(|| "?".into()), if tail.is_empty() { String::new() } else { format!("：{}", tail) }));
                }
                if let Some((code, body)) = http_get_local(port, path, 400) {
                    if code == 200 && (body.contains("ok") || body.trim().is_empty()) {
                        return Ok(());
                    }
                }
                if start.elapsed() > timeout {
                    return Err(format!("{} 核心健康检查超时（{} {}）", name, port, path));
                }
                std::thread::sleep(Duration::from_millis(120));
            }
        };

        if needs_bond {
            let log_path = self.paths.logs_dir().join("embybond.log");
            let mut c = match spawn_child(&self.bond_exe, &["-config", self.paths.bond_config().to_string_lossy().as_ref()], log_path.clone(), "EmbyBond") {
                Ok(c) => c,
                Err(e) => return Err(fail(e)),
            };
            if let Err(e) = health_wait(&mut c, bond_port, "/__embybond/healthz", &log_path, "EmbyBond", Duration::from_secs(12)) {
                shutdown_child(&mut c, "embybond");
                return Err(fail(e));
            }
            bond_child = Some(c);
        }

        if needs_cache {
            let log_path = self.paths.logs_dir().join("ebcache.log");
            let mut c = match spawn_child(&self.cache_exe, &["-config", self.paths.cache_config().to_string_lossy().as_ref()], log_path.clone(), "EBCache") {
                Ok(c) => c,
                Err(e) => {
                    if let Some(mut b) = bond_child.take() {
                        shutdown_child(&mut b, "embybond");
                    }
                    return Err(fail(e));
                }
            };
            if let Err(e) = health_wait(&mut c, config::LOCAL_PORT, "/__ebcache/healthz", &log_path, "EBCache", Duration::from_secs(10)) {
                shutdown_child(&mut c, "ebcache");
                if let Some(mut b) = bond_child.take() {
                    shutdown_child(&mut b, "embybond");
                }
                return Err(fail(e));
            }
            cache_child = Some(c);
        }

        // Commit state.
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.bond = bond_child;
        inner.cache = cache_child;
        inner.running_settings = Some(settings.clone());
        inner.running_exits = exits;
        inner.started_at = Some(now_unix());
        inner.user_stopped = false;
        inner.phase = if warn.is_empty() { "ready".into() } else { "degraded".into() };
        inner.message = warn;
        inner.mode = settings.mode.clone();
        inner.config_version = config_version;
        let st = inner.status();
        drop(inner);
        self.emit_state();
        Ok(st)
    }
}

fn shutdown_child(c: &mut ChildCore, name: &str) {
    // 1. Graceful: parent-controlled stdin stop command, then close stdin.
    if let Some(mut stdin) = c.child.stdin.take() {
        let _ = stdin.write_all(b"stop\n");
        let _ = stdin.flush();
        drop(stdin);
    }
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        match c.child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => {}
            Err(_) => break,
        }
        if Instant::now() > deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    // 2. Timeout: kill only our own child process.
    let _ = c.child.kill();
    let _ = c.child.wait();
    let _ = name;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_url_query_and_credentials_in_logs() {
        let line = r#"probe error https://emby.example/Videos/1/stream?api_key=abc&Token=secret token=xyz Cookie: sid=123"#;
        let clean = redact_log_line(line);
        assert!(!clean.contains("api_key=abc"));
        assert!(!clean.contains("secret"));
        assert!(!clean.contains("xyz"));
        assert!(!clean.contains("sid=123"));
        assert!(clean.contains("[redacted]"));
    }

    #[test]
    fn rolling_log_keeps_at_most_three_files() {
        let dir = std::env::temp_dir().join(format!("embybond-log-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("core.log");
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(dir.join("core.log.1"));
        let _ = fs::remove_file(dir.join("core.log.2"));
        let mut log = RollingLog::open(path.clone()).expect("open");
        // Force rotations with small writes relative to the real limit.
        for _ in 0..3 {
            log.size = LOG_MAX_BYTES;
            log.write_chunk(b"line\n");
        }
        assert!(path.exists());
        assert!(dir.join("core.log.1").exists());
        assert!(dir.join("core.log.2").exists());
        assert!(!dir.join("core.log.3").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}

