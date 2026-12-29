//! Status fan-in: reads both cores' local status endpoints in parallel and
//! merges them with supervisor and Clash state. Never sums different hops'
//! throughputs; the raw core payloads are passed through so the UI can show
//! each stage separately.
//!
//! Status reads reuse the shared loopback-only reqwest client (no system
//! proxy, bounded timeout and response size). When a running core's status
//! read fails, the last valid payload is retained and marked stale.

use crate::clash::ClashState;
use crate::config::{self, LOCAL_PORT};
use crate::supervisor::{http_get_local_limited, CoreStatus, Supervisor};
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const STATUS_MAX_BYTES: usize = 2 * 1024 * 1024;
const STATUS_TIMEOUT_MS: u64 = 900;

#[derive(Clone, Serialize)]
pub struct CoreFetch {
    /// A fresh status payload was fetched successfully in this poll.
    pub ok: bool,
    /// A core process is expected to be running, but this poll failed.
    pub stale: bool,
    pub running: bool,
    pub status: Option<Value>,
    pub error: Option<String>,
    /// Unix seconds of the retained last-good payload when `stale` is true.
    pub cached_at: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct StatusBundle {
    pub core: CoreStatus,
    pub bond: CoreFetch,
    pub cache: CoreFetch,
    pub clash: crate::clash::ClashView,
    pub fetched_at: u64,
    pub local_url_available: bool,
    pub local_url: String,
}

#[derive(Default)]
struct LastGood {
    bond: Option<(Value, u64)>,
    cache: Option<(Value, u64)>,
}

/// Per-process last-good status cache so transient core hiccups don't blank
/// the console; entries are tagged stale rather than presented as live.
#[derive(Default)]
pub struct StatusCache {
    inner: Mutex<LastGood>,
}

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn fetch_one(port: u16, path: &str, running: bool, cache: &Mutex<LastGood>, is_bond: bool) -> CoreFetch {
    if !running {
        return CoreFetch { ok: false, stale: false, running: false, status: None, error: None, cached_at: None };
    }
    let cached_prev = {
        let g = cache.lock().unwrap_or_else(|e| e.into_inner());
        if is_bond { g.bond.clone() } else { g.cache.clone() }
    };
    let (fresh_ok, err_msg) = match http_get_local_limited(port, path, STATUS_TIMEOUT_MS, STATUS_MAX_BYTES) {
        Some((200, body)) => match serde_json::from_str::<Value>(&body) {
            Ok(v) => {
                let ts = now_unix();
                {
                    let mut g = cache.lock().unwrap_or_else(|e| e.into_inner());
                    if is_bond { g.bond = Some((v.clone(), ts)); } else { g.cache = Some((v.clone(), ts)); }
                }
                return CoreFetch { ok: true, stale: false, running: true, status: Some(v), error: None, cached_at: None };
            }
            Err(_) => (false, "核心状态响应无法解析".to_string()),
        },
        Some((code, _)) => (false, format!("核心状态接口返回 HTTP {}", code)),
        None => (false, "状态读取失败或超时（核心进程仍在，稍后自动重试）".to_string()),
    };
    let _ = fresh_ok;
    if let Some((v, ts)) = cached_prev {
        CoreFetch {
            ok: false,
            stale: true,
            running: true,
            status: Some(v),
            error: Some(format!("{}；已保留上次有效数据（{}）", err_msg, ts)),
            cached_at: Some(ts),
        }
    } else {
        CoreFetch { ok: false, stale: true, running: true, status: None, error: Some(err_msg), cached_at: None }
    }
}

pub fn fetch_status(sup: &Supervisor, clash: &ClashState, cache: &StatusCache) -> StatusBundle {
    let core = sup.status();
    let bond_running = core.bond_running;
    let cache_running = core.cache_running;
    // EmbyBond listens on 18096 in aggregate-only mode and 18098 when paired
    // with EBCache; EBCache always listens on the unified player entry 18096.
    let bond_port = config::bond_port_for_mode(&core.mode);
    let cache_port = config::cache_port_for_mode(&core.mode);
    // Parallel fetch of both local status endpoints.
    let (bond, cache_fetch) = std::thread::scope(|scope| {
        let cache_ref = &cache.inner;
        let h1 = scope.spawn(move || fetch_one(bond_port, "/__embybond/status", bond_running, cache_ref, true));
        let h2 = scope.spawn(move || fetch_one(cache_port, "/__ebcache/status", cache_running, cache_ref, false));
        (
            h1.join().unwrap_or_else(|_| CoreFetch { ok: false, stale: true, running: false, status: None, error: Some("状态线程异常".into()), cached_at: None }),
            h2.join().unwrap_or_else(|_| CoreFetch { ok: false, stale: true, running: false, status: None, error: Some("状态线程异常".into()), cached_at: None }),
        )
    });
    // Unified player entry availability: aggregate-only must not depend on
    // EBCache; cache-only must not depend on EmbyBond; aggregate+cache requires
    // both cores up and the cache front door answering.
    let core_up = matches!(core.phase.as_str(), "ready" | "degraded");
    let usable = match core.mode.as_str() {
        config::MODE_AGG_ONLY => core.bond_running && bond.status.is_some(),
        config::MODE_CACHE_ONLY => core.cache_running && cache_fetch.status.is_some(),
        config::MODE_AGG_CACHE => {
            core.bond_running && core.cache_running && bond.status.is_some() && cache_fetch.status.is_some()
        }
        _ => false,
    };
    let local_url_available = core_up && usable;
    let _ = LOCAL_PORT;
    StatusBundle {
        core,
        bond,
        cache: cache_fetch,
        clash: clash.snapshot(),
        fetched_at: now_unix(),
        local_url_available,
        local_url: format!("http://{}", config::LOCAL_LISTEN),
    }
}
