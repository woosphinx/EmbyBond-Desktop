//! Settings model, validation, runtime config generation and atomic on-disk
//! persistence for EmbyBond Desktop.
//!
//! Layout under `%LOCALAPPDATA%\EmbyBondDesktop`:
//!   settings.json                 draft + last applied settings (atomic)
//!   runtime\embybond.json         active EmbyBond runtime config
//!   runtime\embybond.lastgood.json previous usable EmbyBond config
//!   runtime\ebcache.json          active EBCache runtime config
//!   runtime\ebcache.lastgood.json previous usable EBCache config
//!   cache\temp\                   EBCache hybrid temp files (dedicated dir)
//!   stats\embybond-traffic.json   EmbyBond per-node traffic totals
//!   logs\                         core stdout/stderr (sanitized by cores)
//!
//! No Windows account name or developer-machine path is hard-coded.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const LOCAL_LISTEN: &str = "127.0.0.1:18096";
pub const LOCAL_PORT: u16 = 18096;
pub const BOND_LISTEN: &str = "127.0.0.1:18098";
pub const BOND_PORT: u16 = 18098;
pub const DEFAULT_CONTROLLER: &str = "http://127.0.0.1:9097";
pub const DEFAULT_LISTENER_BASE: u16 = 17890;
pub const CACHE_SIZES: [u32; 4] = [256, 512, 1024, 2048];

/// The EmbyBond listen port for a given work mode: aggregate-only listens
/// directly on the unified player entry 18096; aggregate+cache uses 18098 as
/// EBCache's private upstream.
pub fn bond_port_for_mode(mode: &str) -> u16 {
    if mode == MODE_AGG_ONLY { LOCAL_PORT } else { BOND_PORT }
}

pub fn bond_listen_for_mode(mode: &str) -> &'static str {
    if mode == MODE_AGG_ONLY { LOCAL_LISTEN } else { BOND_LISTEN }
}

/// EBCache always listens on the unified player entry 18096.
pub fn cache_port_for_mode(_mode: &str) -> u16 { LOCAL_PORT }

pub const MODE_AGG_CACHE: &str = "aggregate_cache";
pub const MODE_AGG_ONLY: &str = "aggregate";
pub const MODE_CACHE_ONLY: &str = "cache";
pub const MODE_OFF: &str = "off";

pub const CONN_CLASH: &str = "clash";
pub const CONN_MANUAL: &str = "manual";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ExitSetting {
    /// 1..4 -> P1..P4 (display priority order is the array order of `exits`).
    pub slot: u8,
    pub enabled: bool,
    /// Clash/Mihomo node name chosen for this line (clash connection mode).
    pub node: String,
    /// Manual local SOCKS5 endpoint `host:port` (manual connection mode).
    pub manual_socks: String,
}

impl Default for ExitSetting {
    fn default() -> Self {
        ExitSetting { slot: 1, enabled: false, node: String::new(), manual_socks: String::new() }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    /// Emby server origin, e.g. https://emby.example.com
    pub emby_url: String,
    /// aggregate_cache | aggregate | cache | off
    pub mode: String,
    /// clash | manual
    pub connection_mode: String,
    /// Exactly four entries, ordered: P1..P4.
    pub exits: Vec<ExitSetting>,
    pub cache_capacity_mib: u32,
    /// hybrid | memory
    pub cache_mode: String,
    /// Media redirect host allowlist (hostnames only, one per entry).
    pub media_hosts: Vec<String>,
    /// moderate | balanced | fast
    pub target_mode: String,
    /// supplement | balanced
    pub allocation_mode: String,
    /// Local Mihomo external controller (loopback only).
    pub controller_url: String,
    /// Base port for the four Clash extension listeners (ports base+1..base+4).
    pub listener_base_port: u16,
    /// Start with Windows (current user Run key), default off.
    pub autostart: bool,
}

impl Default for Settings {
    fn default() -> Self {
        let mut exits = Vec::new();
        for slot in 1..=4u8 {
            exits.push(ExitSetting { slot, enabled: slot == 1, node: String::new(), manual_socks: String::new() });
        }
        Settings {
            emby_url: String::new(),
            mode: MODE_AGG_CACHE.to_string(),
            connection_mode: CONN_CLASH.to_string(),
            exits,
            cache_capacity_mib: 512,
            cache_mode: "hybrid".to_string(),
            media_hosts: Vec::new(),
            target_mode: "balanced".to_string(),
            allocation_mode: "supplement".to_string(),
            controller_url: DEFAULT_CONTROLLER.to_string(),
            listener_base_port: DEFAULT_LISTENER_BASE,
            autostart: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SettingsStore {
    #[serde(default)]
    pub version: u32,
    /// Last successfully applied (running) configuration, if any.
    #[serde(default)]
    pub applied: Option<Settings>,
    /// Draft edited in the UI; never used to start cores.
    #[serde(default)]
    pub draft: Option<Settings>,
}

impl Settings {
    /// Ensures `exits` has exactly four slots in P1..P4 order and trims text.
    pub fn normalize(&mut self) {
        self.emby_url = self.emby_url.trim().trim_end_matches('/').to_string();
        self.mode = self.mode.trim().to_ascii_lowercase();
        self.connection_mode = self.connection_mode.trim().to_ascii_lowercase();
        self.cache_mode = self.cache_mode.trim().to_ascii_lowercase();
        self.target_mode = self.target_mode.trim().to_ascii_lowercase();
        self.allocation_mode = self.allocation_mode.trim().to_ascii_lowercase();
        self.controller_url = self.controller_url.trim().trim_end_matches('/').to_string();
        self.media_hosts = self
            .media_hosts
            .iter()
            .map(|h| h.trim().trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/').to_ascii_lowercase())
            .filter(|h| !h.is_empty())
            .collect();
        self.media_hosts.dedup();
        let mut slots: [Option<ExitSetting>; 4] = [None, None, None, None];
        for mut e in self.exits.drain(..) {
            if (1..=4).contains(&e.slot) {
                let idx = (e.slot - 1) as usize;
                if slots[idx].is_none() {
                    e.node = e.node.trim().to_string();
                    e.manual_socks = e.manual_socks.trim().to_string();
                    slots[idx] = Some(e);
                }
            }
        }
        for i in 0..4 {
            self.exits.push(slots[i].clone().unwrap_or(ExitSetting { slot: (i + 1) as u8, enabled: false, node: String::new(), manual_socks: String::new() }));
        }
    }

    pub fn needs_bond(&self) -> bool {
        self.mode == MODE_AGG_CACHE || self.mode == MODE_AGG_ONLY
    }

    pub fn needs_cache(&self) -> bool {
        self.mode == MODE_AGG_CACHE || self.mode == MODE_CACHE_ONLY
    }

    pub fn mode_label(&self) -> &'static str {
        match self.mode.as_str() {
            MODE_AGG_CACHE => "聚合 + 缓存",
            MODE_AGG_ONLY => "只聚合",
            MODE_CACHE_ONLY => "只缓存",
            MODE_OFF => "两者关闭",
            _ => "未知",
        }
    }

    /// The listener port for slot i (1..4) of the generated Clash extension.
    pub fn listener_port(&self, slot: u8) -> u16 {
        self.listener_base_port.saturating_add(slot as u16)
    }

    /// Effective local SOCKS endpoint for an enabled slot.
    pub fn socks_for(&self, e: &ExitSetting) -> String {
        if self.connection_mode == CONN_CLASH {
            format!("127.0.0.1:{}", self.listener_port(e.slot))
        } else {
            e.manual_socks.trim().to_string()
        }
    }

    /// Enabled slots in priority order (as listed, which is P1..P4 after normalize).
    pub fn enabled_exits(&self) -> Vec<&ExitSetting> {
        self.exits.iter().filter(|e| e.enabled).collect()
    }
}

fn is_valid_hostname(h: &str) -> bool {
    if h.is_empty() || h.len() > 253 {
        return false;
    }
    if h.contains('/') || h.contains(' ') || h.contains('*') || h.contains(':') {
        return false;
    }
    // IPv4 literal
    if h.chars().all(|c| c.is_ascii_digit() || c == '.') {
        let parts: Vec<&str> = h.split('.').collect();
        if parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.parse::<u16>().map(|n| n <= 255).unwrap_or(false)) {
            return true;
        }
    }
    if h.starts_with('.') || h.ends_with('.') || h.starts_with('-') || h.ends_with('-') {
        return false;
    }
    h.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-') && h.contains('.')
}

/// Validates the host:port form used for SOCKS5 endpoints.
pub fn is_valid_hostport(s: &str) -> bool {
    let Some((host, port)) = s.rsplit_once(':') else { return false };
    if host.is_empty() || host.contains('/') || host.contains(' ') {
        return false;
    }
    let host_ok = host == "127.0.0.1" || host == "localhost" || host.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-');
    if !host_ok {
        return false;
    }
    matches!(port.parse::<u16>(), Ok(p) if p >= 1)
}

/// Parses a loopback controller URL into its port. Only `http://127.0.0.1:<port>`
/// or `http://localhost:<port>` are accepted; any non-loopback host is rejected
/// so the controller client can never be pointed at a remote machine.
pub fn parse_loopback_http(url: &str) -> Result<(String, u16), String> {
    let rest = url.strip_prefix("http://").ok_or_else(|| "控制器地址必须形如 http://127.0.0.1:9097".to_string())?;
    let rest = rest.trim_end_matches('/');
    if rest.contains('/') {
        return Err("控制器地址只需填写 http://127.0.0.1:端口，不要带路径".into());
    }
    let (host, port_s) = rest.rsplit_once(':').ok_or_else(|| "控制器地址缺少端口".to_string())?;
    if host != "127.0.0.1" && host != "localhost" {
        return Err("控制器地址仅允许本机回环地址 127.0.0.1 或 localhost".into());
    }
    let port: u16 = port_s.parse().map_err(|_| "控制器端口无效".to_string())?;
    if port == 0 {
        return Err("控制器端口无效".into());
    }
    Ok((host.to_string(), port))
}

/// Validates a draft. Returns human-readable problems; empty means valid.
pub fn validate(s: &Settings) -> Vec<String> {
    let mut errs: Vec<String> = Vec::new();
    if !matches!(s.mode.as_str(), MODE_AGG_CACHE | MODE_AGG_ONLY | MODE_CACHE_ONLY | MODE_OFF) {
        errs.push("工作模式无效".into());
    }
    if s.mode != MODE_OFF {
        if s.emby_url.is_empty() {
            errs.push("请填写 Emby 服务器地址（例如 https://emby.example.com）".into());
        } else {
            match url_host_scheme(&s.emby_url) {
                Some((scheme, host)) => {
                    if host.is_empty() {
                        errs.push("Emby 服务器地址缺少主机名".into());
                    }
                    if s.needs_bond() && scheme != "https" {
                        errs.push("聚合模式要求 Emby 地址为 https（EmbyBond 核心仅接受 https 源站）".into());
                    } else if scheme != "https" && scheme != "http" {
                        errs.push("Emby 地址必须以 http:// 或 https:// 开头".into());
                    }
                }
                None => errs.push("Emby 服务器地址格式无效".into()),
            }
        }
    }
    if s.needs_bond() {
        if s.media_hosts.is_empty() {
            errs.push("请填写媒体主机白名单（实际媒体跳转主机；若与登录同域可填登录域名）。未填时不会信任任何媒体主机".into());
        }
        for h in &s.media_hosts {
            if !is_valid_hostname(h) {
                errs.push(format!("媒体主机白名单项无效：{}（只填主机名，不含协议/路径/通配符）", h));
            }
        }
        if !matches!(s.target_mode.as_str(), "moderate" | "balanced" | "fast") {
            errs.push("目标模式无效（可选：稳健 2.0× / 均衡 3.0× / 极速 4.0× 缓存感知动态目标）".into());
        }
        if !matches!(s.allocation_mode.as_str(), "supplement" | "balanced") {
            errs.push("分配模式无效（可选：补足 / 均衡）".into());
        }
    }
    if s.needs_cache() {
        if !CACHE_SIZES.contains(&s.cache_capacity_mib) {
            errs.push("缓存容量只能为 256 / 512 / 1024 / 2048 MiB".into());
        }
        if !matches!(s.cache_mode.as_str(), "hybrid" | "memory") {
            errs.push("缓存模式无效（可选：混合缓存 / 纯内存缓存）".into());
        }
    }
    if !matches!(s.connection_mode.as_str(), CONN_CLASH | CONN_MANUAL) {
        errs.push("出口接入方式无效".into());
    }

    // Exits validation
    let enabled = s.enabled_exits();
    if s.needs_bond() {
        if enabled.is_empty() {
            errs.push("至少需要启用 P1 一条线路".into());
        } else {
            let mut prev: Option<u8> = None;
            let mut contiguous = true;
            for e in &enabled {
                if let Some(p) = prev {
                    if e.slot != p + 1 {
                        contiguous = false;
                    }
                } else if e.slot != 1 {
                    contiguous = false;
                }
                prev = Some(e.slot);
            }
            if !contiguous {
                errs.push("线路必须从 P1 开始连续启用（例如 P1、P1+P2、P1+P2+P3、P1–P4），不能跳号".into());
            }
            if s.connection_mode == CONN_CLASH {
                let mut seen: Vec<String> = Vec::new();
                for e in &enabled {
                    if e.node.is_empty() {
                        errs.push(format!("P{} 尚未选择 Clash 节点", e.slot));
                    } else if seen.contains(&e.node) {
                        errs.push(format!("节点「{}」被重复选择，禁止重复使用同一节点作为多条线路", e.node));
                    } else {
                        seen.push(e.node.clone());
                    }
                }
            } else {
                let mut seen: Vec<String> = Vec::new();
                for e in &enabled {
                    if e.manual_socks.is_empty() {
                        errs.push(format!("P{} 尚未填写本地 SOCKS5 地址（host:port）", e.slot));
                    } else if !is_valid_hostport(&e.manual_socks) {
                        errs.push(format!("P{} 的 SOCKS5 地址无效：{}（应形如 127.0.0.1:1080，不要带 socks5://）", e.slot, e.manual_socks));
                    } else if seen.contains(&e.manual_socks) {
                        errs.push(format!("多条线路填写了同一个 SOCKS5 端口 {}；同一入口不能当作多条独立线路", e.manual_socks));
                    } else if e.manual_socks == format!("127.0.0.1:{}", s.listener_port(e.slot)) {
                        errs.push(format!("P{} 的端口不能填 Clash 扩展自己的入口端口", e.slot));
                    } else {
                        seen.push(e.manual_socks.clone());
                    }
                }
            }
        }
    }
    if s.connection_mode == CONN_CLASH && s.needs_bond() {
        if let Err(e) = parse_loopback_http(&s.controller_url) {
            errs.push(e);
        }
        if s.listener_base_port < 1024 || s.listener_base_port > 65000 {
            errs.push("Clash 监听起始端口需在 1024–65000 之间（使用 base+1..base+4）".into());
        } else {
            let p_lo = s.listener_base_port + 1;
            let p_hi = s.listener_base_port + 4;
            if (p_lo..=p_hi).contains(&LOCAL_PORT) || (p_lo..=p_hi).contains(&BOND_PORT) {
                errs.push("Clash 监听端口与本地服务端口 18096/18098 冲突，请调整起始端口".into());
            }
            if let Ok((_, cp)) = parse_loopback_http(&s.controller_url) {
                if (p_lo..=p_hi).contains(&cp) {
                    errs.push("Clash 监听端口与控制器端口冲突，请调整起始端口".into());
                }
            }
        }
    }
    errs
}

fn url_host_scheme(u: &str) -> Option<(String, String)> {
    let (scheme, rest) = u.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or("");
    let host = host.split(':').next().unwrap_or("").to_ascii_lowercase();
    Some((scheme, host))
}

#[allow(dead_code)]
pub fn host_of(url: &str) -> String {
    url_host_scheme(url).map(|(_, h)| h).unwrap_or_default()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ActiveExit {
    pub slot: u8,
    /// Display name recorded in stats: node name or `手动-P1`.
    pub label: String,
    pub socks: String,
}

/// Resolves the effective (contiguous, enabled) exits of a validated config.
pub fn active_exits(s: &Settings) -> Vec<ActiveExit> {
    let mut out = Vec::new();
    for e in s.enabled_exits() {
        let label = if s.connection_mode == CONN_CLASH {
            e.node.clone()
        } else {
            format!("手动-P{}", e.slot)
        };
        out.push(ActiveExit { slot: e.slot, label, socks: s.socks_for(e) });
    }
    out
}

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub data_dir: PathBuf,
}

impl AppPaths {
    pub fn from_env() -> Self {
        let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
        AppPaths { data_dir: base.join("EmbyBondDesktop") }
    }

    pub fn settings_file(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }
    pub fn runtime_dir(&self) -> PathBuf {
        self.data_dir.join("runtime")
    }
    pub fn bond_config(&self) -> PathBuf {
        self.runtime_dir().join("embybond.json")
    }
    pub fn bond_lastgood(&self) -> PathBuf {
        self.runtime_dir().join("embybond.lastgood.json")
    }
    pub fn cache_config(&self) -> PathBuf {
        self.runtime_dir().join("ebcache.json")
    }
    pub fn cache_lastgood(&self) -> PathBuf {
        self.runtime_dir().join("ebcache.lastgood.json")
    }
    pub fn cache_temp(&self) -> PathBuf {
        self.data_dir.join("cache").join("temp")
    }
    pub fn stats_file(&self) -> PathBuf {
        self.data_dir.join("stats").join("embybond-traffic.json")
    }
    pub fn playback_history_file(&self) -> PathBuf {
        self.data_dir.join("history").join("playback-history.json")
    }
    pub fn logs_dir(&self) -> PathBuf {
        self.data_dir.join("logs")
    }

    pub fn ensure(&self) -> io::Result<()> {
        fs::create_dir_all(self.runtime_dir())?;
        fs::create_dir_all(self.cache_temp())?;
        fs::create_dir_all(self.data_dir.join("stats"))?;
        fs::create_dir_all(self.data_dir.join("history"))?;
        fs::create_dir_all(self.logs_dir())?;
        Ok(())
    }
}

/// Writes `bytes` to `target` atomically: temp file in the same directory,
/// then rename over the target. If `keep_lastgood` is set and the target
/// exists, its old content is first copied to the `.lastgood.json` sibling.
pub fn atomic_write(target: &Path, bytes: &[u8], lastgood: Option<&Path>) -> io::Result<()> {
    let dir = target.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent directory"))?;
    fs::create_dir_all(dir)?;
    if let Some(lg) = lastgood {
        if target.exists() {
            let _ = fs::copy(target, lg);
        }
    }
    let tmp = target.with_extension("json.tmp");
    {
        use std::io::Write;
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    // std::fs::rename maps to MoveFileExW(MOVEFILE_REPLACE_EXISTING) on Windows.
    match fs::rename(&tmp, target) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

pub fn load_store(path: &AppPaths) -> SettingsStore {
    let f = path.settings_file();
    let mut store: SettingsStore = match fs::read(&f) {
        Ok(b) => serde_json::from_slice(&b).unwrap_or_default(),
        Err(_) => SettingsStore::default(),
    };
    if let Some(a) = store.applied.as_mut() {
        a.normalize();
    }
    if let Some(d) = store.draft.as_mut() {
        d.normalize();
    } else {
        store.draft = Some(store.applied.clone().unwrap_or_default());
    }
    store
}

pub fn save_store(path: &AppPaths, store: &SettingsStore) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(store).map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    atomic_write(&path.settings_file(), &bytes, None)
}

/// Builds the EmbyBond runtime JSON for the given effective exits.
pub fn build_bond_config(s: &Settings, p: &AppPaths, exits: &[ActiveExit], listen: &str) -> serde_json::Value {
    let exits_json: Vec<serde_json::Value> = exits
        .iter()
        .map(|e| {
            serde_json::json!({
                "name": format!("P{}", e.slot),
                "id": e.label,
                "socks": e.socks,
            })
        })
        .collect();
    let api_exit = exits.first().map(|e| e.socks.clone()).unwrap_or_default();
    // 桌面版以“平滑播放 + 尽快建立缓存预读保护”为优先：把界面上的三档
    // 预设映射为更高的码率倍率，让 EmbyBond 在缓存尚未填满时积极启用
    // 多条线路预读；缓存达到高水位后 EBCache 会暂停读取，EmbyBond 随之
    // 背压停止取流，因此稳态下不会持续多耗流量。
    let (target_mode, safety_factor) = match s.target_mode.as_str() {
        "moderate" => ("custom", 2.0),
        "fast" => ("custom", 4.0),
        _ => ("custom", 3.0),
    };
    // Aggregate+cache: EmbyBond consumes EBCache's read-only cache-watermark
    // feedback and derives the dynamic target itself. Aggregate-only leaves the
    // URL empty and stays completely independent from EBCache.
    let cache_feedback_url = if s.mode == MODE_AGG_CACHE {
        format!("http://{}/__ebcache/feedback", LOCAL_LISTEN)
    } else {
        String::new()
    };
    serde_json::json!({
        "listen": listen,
        "origin": s.emby_url,
        "api_exit": api_exit,
        "exits": exits_json,
        "media_hosts": s.media_hosts,
        "media_redirect_hosts": [],
        "mode": "smart",
        "target_mode": target_mode,
        "safety_factor": safety_factor,
        "allocation_mode": s.allocation_mode,
        "cache_feedback_url": cache_feedback_url,
        "cache_feedback_interval_ms": 1000,
        "aggregate": true,
        // 桌面版默认 sampled：有强 ETag 时仍按严格校验；没有强 ETag 的媒体源
        // （如 strm/对象存储/CDN 跳转）经首/中/尾抽样哈希一致后也可多线聚合。
        "entity_validation": "sampled",
        "fallback_bitrate_mbps": 80,
        "chunk_size_kb": 512,
        // 桌面端放宽单请求窗口与全局缓冲：4 条线路 × 6 并发 × 512 KiB
        // 可同时下载 12 MiB，足够吸收乱序与高延迟抖动，减少有序交付卡顿。
        "window_mb": 16,
        "exit_concurrency": 6,
        // 开启跨线路对冲：队首分块超过近期中位耗时 1.5 倍（上限 4 秒）
        // 仍未返回时，由另一条已验证线路并发补取，避免单线卡死拖住播放。
        "hedge_delay_ms": 1000,
        "chunk_timeout_sec": 15,
        "probe_timeout_sec": 25,
        "mapping_ttl_sec": 10800,
        "max_mappings": 512,
        "global_buffer_mb": 24,
        "max_active_sessions": 2,
        "log_level": "warn",
        "stats_file": p.stats_file().to_string_lossy(),
        "playback_history_file": p.playback_history_file().to_string_lossy(),
    })
}

/// Builds the EBCache runtime JSON. `upstream` is EmbyBond in aggregate+cache
/// mode, or the original Emby URL in cache-only mode.
pub fn build_cache_config(s: &Settings, p: &AppPaths, upstream: &str, listen: &str) -> serde_json::Value {
    serde_json::json!({
        "listen": listen,
        "upstream": upstream,
        "cache": {
            "capacity_mib": s.cache_capacity_mib,
            "mode": s.cache_mode,
            "temp_dir": p.cache_temp().to_string_lossy(),
            "block_kib": 1024,
            "backward_mib": 16,
            "hot_mib": if s.cache_mode == "memory" { 0 } else { 64 },
        },
        "prefetch": {
            "high_watermark": 0.95,
            "low_watermark": 0.75,
            "chunk_kib": 256,
            // EmbyBond 首次起播需要探测线路并抽样校验，首字节通常 2–8 秒；
            // 3 秒看门狗会在首字节到达前反复取消上游请求，造成播放卡顿循环。
            "pause_timeout_sec": 20,
            "no_data_timeout_sec": 20,
        },
        "session": {
            "max_sessions": 1,
            "idle_timeout_sec": 600,
            "stop_grace_sec": 15,
            "small_probe_kib": 1024,
        },
        "tls": { "insecure_skip_verify": false },
        "allowed_redirect_hosts": [],
        "log_level": "info",
    })
}

/// Writes runtime configs atomically (keeping last-good copies).
pub fn write_runtime_configs(s: &Settings, p: &AppPaths, exits: &[ActiveExit], bond_listen: &str, cache_upstream: &str, cache_listen: &str) -> io::Result<()> {
    if s.needs_bond() {
        let v = build_bond_config(s, p, exits, bond_listen);
        atomic_write(&p.bond_config(), serde_json::to_vec_pretty(&v)?.as_slice(), Some(&p.bond_lastgood()))?;
    }
    if s.needs_cache() {
        let v = build_cache_config(s, p, cache_upstream, cache_listen);
        atomic_write(&p.cache_config(), serde_json::to_vec_pretty(&v)?.as_slice(), Some(&p.cache_lastgood()))?;
    }
    Ok(())
}