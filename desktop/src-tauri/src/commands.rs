//! Tauri command handlers and application state.

use crate::clash::{self, BindingResult, ClashState, ClashView};
use crate::config::{self, AppPaths, Settings, SettingsStore};
use crate::status::{self, StatusBundle};
use crate::supervisor::{CoreStatus, Supervisor};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub struct AppStateInner {
    pub paths: AppPaths,
    pub sup: Arc<Supervisor>,
    pub clash: Arc<ClashState>,
    /// Shared serialization point for Clash auto-recovery, active apply, stop
    /// and rollback. Cloned to the background monitor thread.
    pub op_lock: Arc<Mutex<()>>,
    pub status_cache: status::StatusCache,
    pub quitting: Arc<AtomicBool>,
    pub auto_resume: AtomicBool,
    pub memory_secret: Mutex<Option<String>>,
}

#[derive(Clone)]
pub struct AppState {
    pub inner: Arc<AppStateInner>,
}

pub(crate) fn get_secret(inner: &AppStateInner) -> Option<String> {
    #[cfg(windows)]
    {
        if let Some(s) = crate::winutil::cred_load_secret() {
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    inner.memory_secret.lock().unwrap_or_else(|e| e.into_inner()).clone().filter(|s| !s.is_empty())
}

/// Saves the secret to the Windows Credential Manager; falls back to memory.
/// Returns Some(true) when persisted to the credential manager.
fn store_secret(inner: &AppStateInner, secret: &str) -> bool {
    *inner.memory_secret.lock().unwrap_or_else(|e| e.into_inner()) = Some(secret.to_string());
    #[cfg(windows)]
    {
        if crate::winutil::cred_save_secret(secret) {
            return true;
        }
    }
    false
}

fn has_secret(inner: &AppStateInner) -> bool {
    get_secret(inner).is_some()
}

#[derive(Serialize, Clone)]
pub struct PathsDto {
    pub data_dir: String,
    pub bond_config: String,
    pub cache_config: String,
    pub cache_temp: String,
    pub logs_dir: String,
    pub stats_file: String,
}

#[derive(Serialize, Clone)]
pub struct SidecarDto {
    pub embybond: String,
    pub embybond_found: bool,
    pub ebcache: String,
    pub ebcache_found: bool,
}

#[derive(Serialize, Clone)]
pub struct Bootstrap {
    pub app_version: String,
    pub store: SettingsStore,
    pub errors: Vec<String>,
    pub paths: PathsDto,
    pub sidecars: SidecarDto,
    pub clash: ClashView,
    pub core: CoreStatus,
    pub has_secret: bool,
    pub local_url: String,
    pub bond_port: u16,
    pub cache_port: u16,
    pub build_info: serde_json::Value,
}

#[derive(Serialize, Clone)]
pub struct DraftResult {
    pub store: SettingsStore,
    pub errors: Vec<String>,
}

#[derive(Serialize, Clone, Default)]
pub struct ApplyResult {
    pub ok: bool,
    pub message: String,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub store: Option<SettingsStore>,
    pub clash: Option<ClashView>,
    pub core: Option<CoreStatus>,
    pub secret_persisted: Option<bool>,
}

#[derive(Serialize, Clone)]
pub struct ScriptDto {
    pub port_base: u16,
    pub full: String,
    pub snippet: String,
}

fn paths_dto(p: &AppPaths) -> PathsDto {
    PathsDto {
        data_dir: p.data_dir.to_string_lossy().into_owned(),
        bond_config: p.bond_config().to_string_lossy().into_owned(),
        cache_config: p.cache_config().to_string_lossy().into_owned(),
        cache_temp: p.cache_temp().to_string_lossy().into_owned(),
        logs_dir: p.logs_dir().to_string_lossy().into_owned(),
        stats_file: p.stats_file().to_string_lossy().into_owned(),
    }
}

/// Core implementation of "apply": validates, binds Clash nodes (if clash
/// mode), writes runtime configs and restarts cores; on failure restores the
/// previous selection and previous config once (handled by the supervisor).
pub(crate) fn do_apply(inner: &Arc<AppStateInner>, draft: Settings, secret: Option<String>, persist_draft: bool) -> ApplyResult {
    let _guard = inner.op_lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut draft = draft;
    draft.normalize();
    let errors = config::validate(&draft);
    if !errors.is_empty() {
        return ApplyResult { ok: false, message: "配置未通过校验，未做任何更改".into(), errors, ..Default::default() };
    }
    let store0 = config::load_store(&inner.paths);

    let mut secret_persisted: Option<bool> = None;
    if let Some(s) = secret {
        let s = s.trim().to_string();
        if !s.is_empty() {
            secret_persisted = Some(store_secret(inner, &s));
        }
    }
    let secret = get_secret(inner).unwrap_or_default();

    let mut warnings: Vec<String> = Vec::new();
    let mut effective = draft.clone();
    let mut binding: Option<BindingResult> = None;

    if draft.needs_bond() && draft.connection_mode == config::CONN_CLASH {
        match tauri::async_runtime::block_on(clash::apply_bindings(&draft.controller_url, &secret, &draft)) {
            Ok(res) => {
                warnings.extend(res.warnings.clone());
                for e in effective.exits.iter_mut() {
                    if e.enabled && !res.effective_slots.contains(&e.slot) {
                        e.enabled = false;
                    }
                }
                binding = Some(res);
            }
            Err(e) => {
                let view = tauri::async_runtime::block_on(clash::probe_view(&draft.controller_url, &secret, &draft));
                inner.clash.set(view.clone());
                // Safety: if P1 binding failed, a previously running core must not
            // schedule new sessions through a possibly wrong P1 exit. Other
            // apply failures (e.g. port busy) leave an existing core alone.
            if draft.connection_mode == config::CONN_CLASH && e.contains("P1") {
                tauri::async_runtime::block_on(clash::sync_core_control(&draft.mode, true, false));
            }
                return ApplyResult {
                    ok: false,
                    message: e,
                    errors: vec![],
                    warnings,
                    store: Some(store0),
                    clash: Some(view),
                    core: Some(inner.sup.status()),
                    secret_persisted,
                };
            }
        }
    }

    let version: u64 = store0.version as u64 + 1;
    match inner.sup.apply(&effective, version) {
        Ok(core) => {
            let mut store = store0.clone();
            store.version = version as u32;
            store.applied = Some(draft.clone());
            store.draft = Some(draft.clone());
            if let Err(e) = config::save_store(&inner.paths, &store) {
                warnings.push(format!("保存设置文件失败：{}", e));
            }
            if persist_draft {
                inner.auto_resume.store(true, Ordering::SeqCst);
            }
            #[cfg(windows)]
            {
                let exe = std::env::current_exe().unwrap_or_default();
                if draft.autostart && !crate::winutil::set_autostart(true, &exe) {
                    warnings.push("写入开机自启注册表项失败（HKCU Run）".into());
                } else if !draft.autostart {
                    let _ = crate::winutil::set_autostart(false, &exe);
                }
            }
            // New bond process always starts unpaused; clear any stale guard.
            tauri::async_runtime::block_on(clash::sync_core_control(&draft.mode, false, false));
            let view = if draft.needs_bond() && draft.connection_mode == config::CONN_CLASH {
                let v = tauri::async_runtime::block_on(clash::probe_view(&draft.controller_url, &secret, &draft));
                let mut v = v;
                v.warnings = warnings.clone();
                // 应用成功：切换到 applied 驱动的监控/恢复逻辑。
                inner.clash.clear_probe();
                inner.clash.set(v.clone());
                v
            } else {
                inner.clash.clear_probe();
                inner.clash.snapshot()
            };
            if binding.as_ref().map(|b| b.effective_slots.len()).unwrap_or(1) < draft.enabled_exits().len() {
                warnings.push("部分线路未生效：仅按前面连续有效线路运行（详见核心状态）".into());
            }
            ApplyResult {
                ok: true,
                message: format!("已应用（{}）并启动，本地播放器地址：{}", draft.mode_label(), config::LOCAL_LISTEN),
                errors: vec![],
                warnings,
                store: Some(store),
                clash: Some(view),
                core: Some(core),
                secret_persisted,
            }
        }
        Err(e) => {
            if let Some(b) = &binding {
                let fails = tauri::async_runtime::block_on(clash::restore_bindings(&draft.controller_url, &secret, &b.written));
                warnings.extend(fails);
            }
            let view = if draft.needs_bond() && draft.connection_mode == config::CONN_CLASH {
                let v = tauri::async_runtime::block_on(clash::probe_view(&draft.controller_url, &secret, &draft));
                // 应用失败：保留当前草稿的只读探测态，界面继续显示真实连接情况，
                // 而不是在几秒后被覆盖成“尚未应用配置”。
                inner.clash.set_probed(v.clone(), Some(draft.clone()));
                v
            } else {
                inner.clash.sync_probe_draft(&draft);
                inner.clash.snapshot()
            };
            ApplyResult {
                ok: false,
                message: e,
                errors: vec![],
                warnings,
                store: Some(store0),
                clash: Some(view),
                core: Some(inner.sup.status()),
                secret_persisted,
            }
        }
    }
}

#[tauri::command]
pub async fn get_bootstrap(state: tauri::State<'_, AppState>) -> Result<Bootstrap, String> {
    let inner = state.inner.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let store = config::load_store(&inner.paths);
        let errors = store.draft.as_ref().map(config::validate).unwrap_or_default();
        let sidecars = SidecarDto {
            embybond: inner.sup.bond_exe.to_string_lossy().into_owned(),
            embybond_found: inner.sup.bond_exe.is_file(),
            ebcache: inner.sup.cache_exe.to_string_lossy().into_owned(),
            ebcache_found: inner.sup.cache_exe.is_file(),
        };
        let bond_port = config::bond_port_for_mode(
            store.applied.as_ref().map(|a| a.mode.as_str()).unwrap_or(config::MODE_AGG_CACHE),
        );
        Bootstrap {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            store,
            errors,
            paths: paths_dto(&inner.paths),
            sidecars,
            clash: inner.clash.snapshot(),
            core: inner.sup.status(),
            has_secret: has_secret(&inner),
            local_url: format!("http://{}", config::LOCAL_LISTEN),
            bond_port,
            cache_port: config::LOCAL_PORT,
            build_info: crate::build_info::info(),
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(res)
}

#[tauri::command]
pub async fn get_status(state: tauri::State<'_, AppState>) -> Result<StatusBundle, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || status::fetch_status(&inner.sup, &inner.clash, &inner.status_cache))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct PlaybackHistoryDto {
    pub records: Vec<serde_json::Value>,
    pub file_bytes: u64,
    pub max_records: u32,
    pub updated_at: Option<String>,
    pub error: Option<String>,
}

/// Reads the bounded playback diagnostic history file written by EmbyBond.
/// The file is capped at 2 MiB and contains no URLs, tokens or credentials.
#[tauri::command]
pub async fn get_playback_history(state: tauri::State<'_, AppState>) -> Result<PlaybackHistoryDto, String> {
    let path = state.inner.paths.playback_history_file();
    tauri::async_runtime::spawn_blocking(move || -> Result<PlaybackHistoryDto, String> {
        let mut out = PlaybackHistoryDto {
            records: Vec::new(),
            file_bytes: 0,
            max_records: 20,
            updated_at: None,
            error: None,
        };
        let meta = match std::fs::metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
            Err(e) => {
                out.error = Some(format!("读取播放历史失败：{}", e));
                return Ok(out);
            }
        };
        out.file_bytes = meta.len();
        if meta.len() > 2 * 1024 * 1024 {
            out.error = Some("播放历史文件超过 2 MiB 上限，已拒绝读取".into());
            return Ok(out);
        }
        let raw = match std::fs::read(&path) {
            Ok(v) => v,
            Err(e) => {
                out.error = Some(format!("读取播放历史失败：{}", e));
                return Ok(out);
            }
        };
        let value: serde_json::Value = match serde_json::from_slice(&raw) {
            Ok(v) => v,
            Err(e) => {
                out.error = Some(format!("解析播放历史失败：{}", e));
                return Ok(out);
            }
        };
        if let Some(max) = value.get("max_records").and_then(|v| v.as_u64()) {
            out.max_records = max.min(20) as u32;
        }
        out.updated_at = value.get("updated_at").and_then(|v| v.as_str()).map(|s| s.to_string());
        if let Some(records) = value.get("records").and_then(|v| v.as_array()) {
            // Newest first for console display; keep at most 20.
            out.records = records.iter().rev().take(20).cloned().collect();
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_draft(state: tauri::State<'_, AppState>, mut draft: Settings) -> Result<DraftResult, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner.op_lock.lock().unwrap_or_else(|e| e.into_inner());
        draft.normalize();
        let errors = config::validate(&draft);
        inner.clash.sync_probe_draft(&draft);
        let mut store = config::load_store(&inner.paths);
        store.draft = Some(draft);
        config::save_store(&inner.paths, &store).map_err(|e| format!("保存草稿失败：{}", e))?;
        Ok(DraftResult { store, errors })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_settings(state: tauri::State<'_, AppState>, draft: Settings, secret: Option<String>) -> Result<ApplyResult, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || do_apply(&inner, draft, secret, true))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_service(state: tauri::State<'_, AppState>) -> Result<ApplyResult, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = config::load_store(&inner.paths);
        match store.applied.clone() {
            Some(applied) => {
                inner.auto_resume.store(true, Ordering::SeqCst);
                do_apply(&inner, applied, None, false)
            }
            None => ApplyResult { ok: false, message: "尚未应用任何配置，请先填写配置并点击「应用并启动」".into(), ..Default::default() },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn stop_service(state: tauri::State<'_, AppState>) -> Result<ApplyResult, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner.op_lock.lock().unwrap_or_else(|e| e.into_inner());
        inner.auto_resume.store(false, Ordering::SeqCst);
        let core = inner.sup.stop();
        ApplyResult {
            ok: true,
            message: "已手动停止核心服务".into(),
            core: Some(core),
            store: Some(config::load_store(&inner.paths)),
            clash: Some(inner.clash.snapshot()),
            ..Default::default()
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clash_probe(state: tauri::State<'_, AppState>, controller_url: String, secret: Option<String>, draft: Settings) -> Result<ClashView, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 本次探测优先使用调用方新填的密钥；只有确认密钥被 Clash 接受（已通过鉴权）后
        // 才写入凭据管理器，避免填错密钥时把之前保存正确的密钥覆盖掉。
        let provided: Option<String> = secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let existing = get_secret(&inner).unwrap_or_default();
        let probe_secret = provided.clone().unwrap_or_else(|| existing.clone());
        let mut draft = draft;
        if draft.controller_url.trim().is_empty() {
            draft.controller_url = controller_url.trim().to_string();
        }
        draft.normalize();
        let url = if draft.controller_url.is_empty() { controller_url.trim().to_string() } else { draft.controller_url.clone() };
        let view = tauri::async_runtime::block_on(clash::probe_view(&url, &probe_secret, &draft));
        let auth_ok = matches!(view.state.as_str(), "ok" | "script_missing" | "partial_script" | "waiting_nodes");
        if auth_ok {
            if let Some(s) = provided {
                let _ = store_secret(&inner, &s);
            }
        }
        // 只要草稿是 Clash 聚合模式，就记住这次探测草稿，供后台监控在“尚未应用”
        // 阶段继续做只读刷新，避免几秒后把刚读到的节点列表覆盖为“尚未应用配置”。
        let hold = if draft.needs_bond() && draft.connection_mode == config::CONN_CLASH { Some(draft) } else { None };
        inner.clash.set_probed(view.clone(), hold);
        view
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_extension_script(state: tauri::State<'_, AppState>, port_base: Option<u16>) -> Result<ScriptDto, String> {
    let store = config::load_store(&state.inner.paths);
    let base = port_base
        .filter(|p| (1024..=65000).contains(p))
        .or_else(|| store.draft.as_ref().map(|d| d.listener_base_port).filter(|p| (1024..=65000).contains(p)))
        .unwrap_or(config::DEFAULT_LISTENER_BASE);
    let (full, snippet) = clash::build_extension_script(base);
    Ok(ScriptDto { port_base: base, full, snippet })
}

#[tauri::command]
pub async fn clear_secret(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        *inner.memory_secret.lock().unwrap_or_else(|e| e.into_inner()) = None;
        #[cfg(windows)]
        {
            let _ = crate::winutil::cred_delete_secret();
        }
        true
    })
    .await
    .map_err(|e| e.to_string())
}

pub fn quit_now(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<AppState>() {
        state.inner.quitting.store(true, Ordering::SeqCst);
        state.inner.auto_resume.store(false, Ordering::SeqCst);
        let _guard = state.inner.op_lock.lock().unwrap_or_else(|e| e.into_inner());
        state.inner.sup.shutdown_for_exit();
    }
    app.exit(0);
}

#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    quit_now(&app);
}

/// Auto-resume loop: on app start (and after Clash/network becomes ready),
/// starts cores from the last applied settings if the service is stopped and
/// the user has not manually stopped it.
pub fn spawn_auto_resume(inner: Arc<AppStateInner>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(10));
        if !inner.auto_resume.load(Ordering::SeqCst) {
            continue;
        }
        if inner.quitting.load(Ordering::SeqCst) {
            return;
        }
        let st = inner.sup.status();
        if matches!(st.phase.as_str(), "ready" | "degraded" | "starting" | "stopping") {
            continue;
        }
        if st.user_stopped {
            continue;
        }
        let store = config::load_store(&inner.paths);
        let Some(applied) = store.applied else { continue };
        if applied.mode == config::MODE_OFF {
            continue;
        }
        let _ = do_apply(&inner, applied, None, false);
    });
}