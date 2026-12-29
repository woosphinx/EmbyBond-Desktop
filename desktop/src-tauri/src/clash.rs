//! Clash Verge Rev (Mihomo) integration: generated extension script, local
//! controller API client, binding apply/restore/verify and low-frequency
//! background state refresh.

use crate::config::{self, Settings};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const GROUP_NAMES: [&str; 4] = ["EmbyBond-P1", "EmbyBond-P2", "EmbyBond-P3", "EmbyBond-P4"];
pub const LISTENER_NAMES: [&str; 4] = ["EmbyBond-In1", "EmbyBond-In2", "EmbyBond-In3", "EmbyBond-In4"];

// ---------------------------------------------------------------------------
// Extension script generation
// ---------------------------------------------------------------------------

const EXT_HEADER: &str = r#"// ============================================================
// EmbyBond Desktop — Clash Verge Rev 扩展脚本（v1）
// 生成参数：监听起始端口 __BASE_PORT__（实际监听 127.0.0.1:__P1__ ~ __P4__）
// 说明：
//   1. 仅新增 EmbyBond-P1..P4 四个 select 策略组和 EmbyBond-In1..In4 四个
//      本地 SOCKS5 监听器，固定绑定 127.0.0.1；不改 mixed-port、DNS、规则、TUN
//      和现有策略组。
//   2. 组内第一个成员是 REJECT：在 Desktop 应用绑定之前不会被选中使用；
//      节点列表为空时组内只有 REJECT，仍是合法配置，等订阅/Provider 加载后
//      重新应用扩展即可补齐节点。
//   3. 重复应用同一脚本只保留一份；名称/端口冲突或已有同名但内容不同的条目
//      会抛错停止，不自动覆盖。
//   4. 脚本不决定实际选中项（Mihomo 可能恢复历史选择）；实际节点由
//      Desktop 通过本机控制器写入并读回校验。
// ============================================================
"#;

const EXT_FUNCTION: &str = r#"function addEmbyBond(config) {
  const PREFIX_GROUP = "EmbyBond-P";
  const PREFIX_IN = "EmbyBond-In";
  const BASE_PORT = __BASE_PORT__;
  const SLOTS = [1, 2, 3, 4];
  if (!config || typeof config !== "object") {
    throw new Error("EmbyBond 扩展未应用：配置为空或格式无效");
  }
  const nodeNames = (Array.isArray(config.proxies) ? config.proxies : [])
    .map(p => p && p.name)
    .filter(n => typeof n === "string" && n.length > 0);
  const nodeSet = new Set(nodeNames);
  const providerNames = (config["proxy-providers"] && typeof config["proxy-providers"] === "object")
    ? Object.keys(config["proxy-providers"]) : [];
  const oldGroups = Array.isArray(config["proxy-groups"]) ? config["proxy-groups"] : [];
  let oldListeners = [];
  if (config.listeners !== undefined && config.listeners !== null) {
    if (!Array.isArray(config.listeners)) {
      throw new Error("EmbyBond 扩展未应用：listeners 字段存在但不是数组");
    }
    oldListeners = config.listeners;
  }
  const topPorts = {};
  for (const key of ["port", "socks-port", "mixed-port", "redir-port", "tproxy-port"]) {
    if (Number.isInteger(config[key]) && config[key] > 0) topPorts[config[key]] = key;
  }
  const isOwnGroup = g => !!(g && g.name && String(g.name).startsWith(PREFIX_GROUP) &&
    g.type === "select" && Array.isArray(g.proxies) && g.proxies.length > 0 && g.proxies[0] === "REJECT");
  const isOwnListener = l => !!(l && SLOTS.some(s => l.name === PREFIX_IN + s) &&
    l.type === "socks" && l.listen === "127.0.0.1" &&
    Number.isInteger(l.port) && l.port === BASE_PORT + Number(String(l.name).slice(PREFIX_IN.length)) &&
    l.proxy === PREFIX_GROUP + String(l.name).slice(PREFIX_IN.length));

  const errors = [];
  for (const slot of SLOTS) {
    const gname = PREFIX_GROUP + slot;
    const iname = PREFIX_IN + slot;
    const port = BASE_PORT + slot;
    if (nodeSet.has(gname) || nodeSet.has(iname)) {
      errors.push("节点名称冲突：已有节点使用了保留名称 \"" + gname + "\" 或 \"" + iname + "\"");
    }
    for (const g of oldGroups) {
      if (!g) continue;
      if (g.name === gname && !isOwnGroup(g)) {
        errors.push("策略组名称冲突：已存在名为 \"" + gname + "\" 但并非本扩展创建的策略组（类型或内容不同）");
      } else if (g.name === iname) {
        errors.push("策略组名称冲突：已存在名为 \"" + iname + "\" 的策略组");
      }
    }
    for (const l of oldListeners) {
      if (!l) continue;
      const lname = typeof l.name === "string" ? l.name : "";
      if (lname === iname) {
        if (!isOwnListener(l)) {
          errors.push("监听器冲突：已存在名为 \"" + iname + "\" 的监听器，但内容与扩展定义不同（需 type=socks、listen=127.0.0.1、port=" + port + "、proxy=" + gname + "）");
        }
      } else if (l.port === port) {
        errors.push("端口冲突：监听端口 " + port + " 已被其他监听器 \"" + (lname || "(未命名)") + "\" 占用");
      } else if (lname === gname) {
        errors.push("监听器名称冲突：已有监听器使用了保留名称 \"" + gname + "\"");
      }
    }
    if (topPorts[port]) {
      errors.push("端口冲突：端口 " + port + " 已被顶层 " + topPorts[port] + " 占用");
    }
  }
  if (errors.length > 0) {
    throw new Error("EmbyBond 扩展未应用：\n- " + errors.join("\n- "));
  }

  const newGroups = [];
  const newListeners = [];
  for (const slot of SLOTS) {
    const gname = PREFIX_GROUP + slot;
    const iname = PREFIX_IN + slot;
    const port = BASE_PORT + slot;
    const group = { name: gname, type: "select", proxies: ["REJECT"].concat(nodeNames) };
    if (providerNames.length > 0) group.use = providerNames.slice();
    newGroups.push(group);
    newListeners.push({ name: iname, type: "socks", listen: "127.0.0.1", port: port, proxy: gname, udp: false });
  }
  config["proxy-groups"] = oldGroups.filter(g => !isOwnGroup(g)).concat(newGroups);
  config.listeners = oldListeners.filter(l => !isOwnListener(l)).concat(newListeners);
  return config;
}
"#;

const EXT_MAIN: &str = r#"
// 新脚本（或空白脚本）入口：不要与已有脚本重复定义 main。
function main(config) {
  return addEmbyBond(config);
}
"#;

fn fill_ports(tpl: &str, base_port: u16) -> String {
    tpl.replace("__BASE_PORT__", &base_port.to_string())
        .replace("__P1__", &(base_port + 1).to_string())
        .replace("__P2__", &(base_port + 2).to_string())
        .replace("__P3__", &(base_port + 3).to_string())
        .replace("__P4__", &(base_port + 4).to_string())
}

/// Returns (full script for a new/empty extension, merge snippet for an
/// existing script). The snippet contains only the helper definition and a
/// usage comment so the existing `main` is never defined twice.
pub fn build_extension_script(base_port: u16) -> (String, String) {
    let header = fill_ports(EXT_HEADER, base_port);
    let func = fill_ports(EXT_FUNCTION, base_port);
    let full = format!("{header}\n{func}{EXT_MAIN}");
    let snippet = format!(
        "{header}\n// 合并到已有扩展脚本时：把下面整个函数粘贴到你的脚本中（不要粘贴 main），\n// 然后在你的 main(config) 返回最终配置之前加入一行：\n//   config = addEmbyBond(config);\n{func}"
    );
    (full, snippet)
}

// ---------------------------------------------------------------------------
// Controller client
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub enum ClashErr {
    InvalidUrl(String),
    Unreachable,
    Unauthorized,
    Http(u16, String),
    BadResponse(String),
}

impl ClashErr {
    pub fn zh(&self, url: &str) -> String {
        match self {
            ClashErr::InvalidUrl(e) => e.clone(),
            ClashErr::Unreachable => format!(
                "无法连接 Clash 控制器（{}）。请确认 Clash Verge Rev 正在运行，并已启用外部控制/本地 API（地址与密钥与本页一致）",
                url
            ),
            ClashErr::Unauthorized => "Clash 控制器鉴权失败：密钥（secret）不正确或为空。请在 Clash Verge Rev 设置中核对 external-controller 的 secret 后重新填写".into(),
            ClashErr::Http(c, _) => format!("Clash 控制器返回 HTTP {}", c),
            ClashErr::BadResponse(m) => format!("Clash 控制器响应无法解析：{}", m),
        }
    }
}

pub struct ClashClient {
    pub base: String,
    pub url: String,
    secret: String,
    http: reqwest::Client,
}

impl ClashClient {
    pub fn new(controller_url: &str, secret: &str) -> Result<Self, ClashErr> {
        let (host, port) = config::parse_loopback_http(controller_url).map_err(ClashErr::InvalidUrl)?;
        let base = format!("http://{}:{}", host, port);
        let http = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(2500))
            .connect_timeout(Duration::from_millis(1200))
            .build()
            .map_err(|e| ClashErr::BadResponse(e.to_string()))?;
        Ok(ClashClient { url: format!("http://{}:{}", host, port), base, secret: secret.to_string(), http })
    }

    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, ClashErr> {
        let mut rb = self.http.request(method, format!("{}{}", self.base, path));
        if !self.secret.is_empty() {
            rb = rb.bearer_auth(&self.secret);
        }
        if let Some(b) = body {
            rb = rb.json(&b);
        }
        let resp = rb.send().await.map_err(|_| ClashErr::Unreachable)?;
        let status = resp.status().as_u16();
        if status == 401 || status == 403 {
            return Err(ClashErr::Unauthorized);
        }
        let text = resp.text().await.unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(ClashErr::Http(status, text.chars().take(160).collect()));
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| ClashErr::BadResponse(e.to_string()))
    }

    pub async fn version(&self) -> Result<Value, ClashErr> {
        self.req(reqwest::Method::GET, "/version", None).await
    }
    pub async fn proxies(&self) -> Result<Value, ClashErr> {
        self.req(reqwest::Method::GET, "/proxies", None).await
    }
    pub async fn connections(&self) -> Result<Value, ClashErr> {
        self.req(reqwest::Method::GET, "/connections", None).await
    }
    pub async fn select(&self, group: &str, node: &str) -> Result<(), ClashErr> {
        self.req(reqwest::Method::PUT, &format!("/proxies/{}", urlencode(group)), Some(json!({ "name": node }))).await.map(|_| ())
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// View / state DTOs
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct GroupView {
    pub slot: u8,
    pub group: String,
    pub exists: bool,
    pub type_ok: bool,
    pub candidates: Vec<String>,
    pub member_count: usize,
    pub now: Option<String>,
    pub has_reject: bool,
    pub configured: Option<String>,
    pub binding_ok: Option<bool>,
    pub node_available: Option<bool>,
    pub entry_port: u16,
    pub entry_ok: Option<bool>,
    pub exit_verified: bool,
    pub exit_evidence: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClashView {
    pub state: String,
    pub message: String,
    pub version: String,
    pub controller_url: String,
    pub checked_at: u64,
    pub groups: Vec<GroupView>,
    pub paused: bool,
    pub warnings: Vec<String>,
}

impl Default for ClashView {
    fn default() -> Self {
        ClashView {
            state: "unconfigured".into(),
            message: "尚未连接 Clash 控制器".into(),
            version: String::new(),
            controller_url: String::new(),
            checked_at: 0,
            groups: Vec::new(),
            paused: false,
            warnings: Vec::new(),
        }
    }
}

#[derive(Default)]
pub struct ClashState {
    pub view: Mutex<ClashView>,
    /// 本次会话最近一次“测试连接 / 读取节点”所对应的草稿。
    ///
    /// 用户只保存了草稿、尚未点击“应用配置”时，后台监控没有可用的 applied
    /// 配置；若此时直接把视图覆盖为“尚未应用配置”，前端 1 秒轮询就会把刚读到的
    /// 扩展组、节点列表清空。因此只要这里存在一份 Clash 聚合模式的草稿，监控线程
    /// 就按它做只读探测刷新，而不是覆盖成未配置占位视图。
    pub probe_draft: Mutex<Option<Settings>>,
}

impl ClashState {
    pub fn new() -> Self {
        ClashState::default()
    }
    pub fn snapshot(&self) -> ClashView {
        self.view.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    pub fn set(&self, v: ClashView) {
        *self.view.lock().unwrap_or_else(|e| e.into_inner()) = v;
    }
    /// 记录一次探测结果；`draft` 为 None 表示当前草稿不需要 Clash 控制器（如手动模式）。
    pub fn set_probed(&self, v: ClashView, draft: Option<Settings>) {
        *self.view.lock().unwrap_or_else(|e| e.into_inner()) = v;
        *self.probe_draft.lock().unwrap_or_else(|e| e.into_inner()) = draft;
    }
    /// 应用成功后清除草稿探测态，此后由 applied 配置的恢复逻辑接管。
    pub fn clear_probe(&self) {
        *self.probe_draft.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    pub fn probe_draft(&self) -> Option<Settings> {
        self.probe_draft.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    /// 草稿保存时同步到探测快照：切离 Clash 聚合模式则丢弃；否则更新控制器地址、
    /// 端口基址与线路选择，供下一轮监控探测使用。
    pub fn sync_probe_draft(&self, draft: &Settings) {
        let mut g = self.probe_draft.lock().unwrap_or_else(|e| e.into_inner());
        if g.is_none() {
            return;
        }
        if !(draft.needs_bond() && draft.connection_mode == config::CONN_CLASH) {
            *g = None;
            return;
        }
        if let Some(hold) = g.as_mut() {
            hold.emby_url = draft.emby_url.clone();
            hold.mode = draft.mode.clone();
            hold.connection_mode = draft.connection_mode.clone();
            hold.controller_url = draft.controller_url.clone();
            hold.listener_base_port = draft.listener_base_port;
            hold.exits = draft.exits.clone();
        }
    }
}

fn builtin_names() -> &'static [&'static str] {
    &["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL", "PASS"]
}

fn is_policy_type(t: &str) -> bool {
    matches!(
        t.to_ascii_lowercase().as_str(),
        "selector" | "select" | "urltest" | "url-test" | "fallback" | "loadbalance" | "load-balance" | "relay" | "direct" | "reject" | "reject-drop" | "pass" | "compatible" | "dns"
    )
}

/// Extracts concrete proxy node names from a select group: only real proxy
/// protocols (exclude policy groups, DIRECT/REJECT/GLOBAL and EmbyBond groups).
pub fn concrete_candidates(proxies: &Value, group_all: &[String]) -> Vec<String> {
    let builtin = builtin_names();
    let mut out = Vec::new();
    for name in group_all {
        if builtin.contains(&name.as_str()) || name.starts_with("EmbyBond-") {
            continue;
        }
        if let Some(entry) = proxies.get(name) {
            let t = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if !t.is_empty() && !is_policy_type(t) {
                out.push(name.clone());
            }
        }
    }
    // provider-only nodes may not appear under /proxies top-level keys in some
    // versions; /proxies does include them, so the loop above is sufficient.
    out
}

/// SOCKS5 method negotiation against a local listener: proves the entry port
/// is listening and speaking SOCKS5 (not that a specific exit is verified).
pub fn socks5_handshake(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(400)));
    if s.write_all(&[0x05, 0x01, 0x00]).is_err() {
        return false;
    }
    let mut buf = [0u8; 2];
    matches!(s.read_exact(&mut buf), Ok(())) && buf == [0x05, 0x00]
}

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Builds the per-line view from controller /proxies data and cached evidence.
/// `configured` maps slot -> chosen node (from applied settings).
/// `evidence` maps group name -> (verified, text).
pub fn build_view(
    proxies: &Value,
    version: &str,
    controller_url: &str,
    listener_base: u16,
    configured: &HashMap<u8, String>,
    evidence: &HashMap<String, (bool, String)>,
) -> ClashView {
    let mut groups = Vec::new();
    let mut any_group = false;
    let mut total_candidates = 0usize;
    for i in 0..4usize {
        let slot = (i + 1) as u8;
        let gname = GROUP_NAMES[i];
        let port = listener_base.saturating_add(slot as u16);
        let mut gv = GroupView {
            slot,
            group: gname.to_string(),
            exists: false,
            type_ok: false,
            candidates: vec![],
            member_count: 0,
            now: None,
            has_reject: false,
            configured: configured.get(&slot).cloned().filter(|s| !s.is_empty()),
            binding_ok: None,
            node_available: None,
            entry_port: port,
            entry_ok: None,
            exit_verified: false,
            exit_evidence: "未核实".into(),
        };
        if let Some(g) = proxies.get(gname) {
            let gtype = g.get("type").and_then(|v| v.as_str()).unwrap_or("");
            gv.exists = true;
            gv.type_ok = gtype.eq_ignore_ascii_case("selector") || gtype.eq_ignore_ascii_case("select");
            let all: Vec<String> = g
                .get("all")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            gv.now = g.get("now").and_then(|v| v.as_str()).map(|s| s.to_string());
            gv.has_reject = all.iter().any(|n| n == "REJECT");
            gv.member_count = all.len();
            gv.candidates = concrete_candidates(proxies, &all);
            total_candidates += gv.candidates.len();
            if let Some(c) = &gv.configured {
                gv.node_available = Some(all.iter().any(|n| n == c));
                gv.binding_ok = Some(gv.now.as_deref() == Some(c.as_str()));
            }
            any_group = true;
        }
        gv.entry_ok = if gv.exists { Some(socks5_handshake(port)) } else { None };
        if let Some((v, t)) = evidence.get(gname) {
            gv.exit_verified = *v;
            gv.exit_evidence = t.clone();
        }
        groups.push(gv);
    }
    let (state, message) = if !any_group {
        ("script_missing".to_string(), "未检测到 EmbyBond 扩展（EmbyBond-P1..P4）。请在 Clash Verge Rev 中创建/编辑扩展脚本并粘贴本页生成的脚本，保存并应用配置文件后重新检测。".to_string())
    } else if total_candidates == 0 {
        ("waiting_nodes".to_string(), "扩展组已存在，但策略组内还没有可用节点（仅 REJECT）。请确认订阅或 Provider 已加载完成，随后重新应用扩展脚本。".to_string())
    } else {
        let missing: Vec<&str> = groups.iter().filter(|g| !g.exists).map(|g| g.group.as_str()).collect();
        if missing.is_empty() {
            ("ok".to_string(), "已连接 Clash，扩展组就绪".to_string())
        } else {
            ("partial_script".to_string(), format!("扩展组不完整，缺少：{}。请重新应用扩展脚本。", missing.join("、")))
        }
    };
    ClashView {
        state,
        message,
        version: version.to_string(),
        controller_url: controller_url.to_string(),
        checked_at: now_unix(),
        groups,
        paused: false,
        warnings: Vec::new(),
    }
}

/// Analyzes /connections to see whether a connection currently chains through
/// the given EmbyBond group with a concrete node. Best-effort evidence only.
pub fn exit_evidence_from_connections(conns: &Value) -> HashMap<String, (bool, String)> {
    let mut map: HashMap<String, (bool, String)> = HashMap::new();
    let list = conns.get("connections").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let builtin = builtin_names();
    for c in list {
        let chains: Vec<String> = c
            .get("chains")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        for i in 0..4 {
            let g = GROUP_NAMES[i];
            if chains.iter().any(|ch| ch == g) {
                let exit = chains.iter().find(|ch| !ch.starts_with("EmbyBond-") && !builtin.contains(&ch.as_str()));
                if let Some(node) = exit {
                    map.insert(g.to_string(), (true, format!("已核实：/connections 观察到连接经 {} → {}", g, node)));
                }
            }
        }
    }
    map
}

// ---------------------------------------------------------------------------
// Probe / refresh
// ---------------------------------------------------------------------------

/// Live probe used by the UI "测试连接" button and by the background monitor.
pub async fn probe_view(controller_url: &str, secret: &str, settings: &Settings) -> ClashView {
    let now = now_unix();
    let client = match ClashClient::new(controller_url, secret) {
        Ok(c) => c,
        Err(e) => {
            return ClashView {
                state: "invalid_url".into(),
                message: e.zh(controller_url),
                controller_url: controller_url.to_string(),
                checked_at: now,
                ..ClashView::default()
            }
        }
    };
    let version = match client.version().await {
        Ok(v) => v.get("version").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        Err(e) => {
            return ClashView {
                state: match e {
                    ClashErr::Unauthorized => "unauthorized".into(),
                    _ => "unreachable".into(),
                },
                message: e.zh(&client.url),
                controller_url: controller_url.to_string(),
                checked_at: now,
                ..ClashView::default()
            }
        }
    };
    let proxies = match client.proxies().await {
        Ok(v) => v.get("proxies").cloned().unwrap_or(Value::Null),
        Err(e) => {
            return ClashView {
                state: "unreachable".into(),
                message: e.zh(&client.url),
                version,
                controller_url: controller_url.to_string(),
                checked_at: now,
                ..ClashView::default()
            }
        }
    };
    let mut configured: HashMap<u8, String> = HashMap::new();
    if settings.needs_bond() && settings.connection_mode == config::CONN_CLASH {
        for e in settings.enabled_exits() {
            if !e.node.is_empty() {
                configured.insert(e.slot, e.node.clone());
            }
        }
    }
    let evidence = match client.connections().await {
        Ok(c) => exit_evidence_from_connections(&c),
        Err(_) => HashMap::new(),
    };
    build_view(&proxies, &version, controller_url, settings.listener_base_port, &configured, &evidence)
}

// ---------------------------------------------------------------------------
// Binding apply / restore
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Default)]
pub struct WrittenBinding {
    pub slot: u8,
    pub group: String,
    /// Selection before we wrote (empty string means it was absent).
    pub old_now: String,
    /// What we wrote (node or REJECT).
    pub new_now: String,
}

#[derive(Clone, Debug, Serialize, Default)]
pub struct BindingResult {
    /// Slots that are effectively usable (contiguous from P1).
    pub effective_slots: Vec<u8>,
    pub written: Vec<WrittenBinding>,
    pub warnings: Vec<String>,
}

/// Puts the controller selection of enabled slots to the configured nodes and
/// reads each one back. Returns the effective contiguous prefix: if P1's node
/// is unavailable the call fails (aggregation paused); if a later line's node
/// is unavailable or read-back mismatches, the effective set is truncated
/// before that line and a warning is returned. Slots outside the effective set
/// are pointed at REJECT (when the group has REJECT) so no accidental node or
/// direct fallback can carry traffic.
pub async fn apply_bindings(controller_url: &str, secret: &str, settings: &Settings) -> Result<BindingResult, String> {
    let client = ClashClient::new(controller_url, secret).map_err(|e| e.zh(controller_url))?;
    client.version().await.map_err(|e| e.zh(&client.url))?;
    let proxies = client.proxies().await.map_err(|e| e.zh(&client.url))?.get("proxies").cloned().unwrap_or(Value::Null);

    let mut res = BindingResult::default();
    let enabled = settings.enabled_exits();
    let mut effective_end: u8 = 0;
    let mut stop_reason: Option<String> = None;

    for e in &enabled {
        let idx = (e.slot - 1) as usize;
        let gname = GROUP_NAMES[idx];
        let group = proxies.get(gname);
        let group = match group {
            Some(g) if g.is_object() => g,
            _ => {
                let msg = if e.slot == 1 {
                    "未检测到 EmbyBond 扩展（EmbyBond-P1..P4）。请在 Clash Verge Rev 中粘贴并应用扩展脚本后重试".to_string()
                } else {
                    format!("未检测到策略组 {}", gname)
                };
                if e.slot == 1 {
                    restore_bindings(client.url.as_str(), secret, &res.written).await;
                    return Err(msg);
                }
                stop_reason = Some(msg);
                break;
            }
        };
        let all: Vec<String> = group
            .get("all")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let now = group.get("now").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let candidates = concrete_candidates(&proxies, &all);
        let node = &e.node;
        let available = all.iter().any(|n| n == node) && candidates.iter().any(|n| n == node);
        if !available {
            let msg = format!(
                "P{} 节点「{}」当前不在 {} 的可用节点中（可能订阅更新后更名、失效或 Provider 尚未加载）。禁止自动替换其他节点，也不会直连",
                e.slot, node, gname
            );
            if e.slot == 1 {
                // Safety: point P1 to REJECT so no new aggregation can leave via a
                // silently substituted node, then restore what we changed on error.
                let mut writes = res.written.clone();
                if now != "REJECT" && all.iter().any(|n| n == "REJECT") {
                    if client.select(gname, "REJECT").await.is_ok() {
                        writes.push(WrittenBinding { slot: 1, group: gname.to_string(), old_now: now.clone(), new_now: "REJECT".into() });
                    }
                }
                restore_bindings(&client.url, secret, &writes).await;
                return Err(format!("{}。已暂停聚合", msg));
            }
            res.warnings.push(format!("{}；已保留前面连续可用线路", msg));
            stop_reason = Some(msg);
            break;
        }
        if now != *node {
            if client.select(gname, node).await.is_err() {
                let msg = format!("无法将 {} 选中项写入节点「{}」", gname, node);
                if e.slot == 1 {
                    restore_bindings(&client.url, secret, &res.written).await;
                    return Err(format!("{}，已暂停聚合", msg));
                }
                res.warnings.push(format!("{}；已保留前面连续可用线路", msg));
                break;
            }
            res.written.push(WrittenBinding { slot: e.slot, group: gname.to_string(), old_now: now.clone(), new_now: node.clone() });
        }
        // Read back and verify.
        let verified = match client.proxies().await {
            Ok(p) => p
                .get("proxies")
                .and_then(|p| p.get(gname))
                .and_then(|g| g.get("now"))
                .and_then(|v| v.as_str())
                .map(|s| s == node.as_str())
                .unwrap_or(false),
            Err(_) => false,
        };
        if !verified {
            let msg = format!("{} 绑定读回不一致（期望「{}」）", gname, node);
            if e.slot == 1 {
                restore_bindings(&client.url, secret, &res.written).await;
                return Err(format!("{}，已暂停聚合", msg));
            }
            res.warnings.push(format!("{}；已保留前面连续可用线路", msg));
            break;
        }
        effective_end = e.slot;
    }

    let _ = stop_reason;
    res.effective_slots = (1..=effective_end).collect();

    // Disabled / non-effective slots: point them at REJECT after the new
    // config commits (the supervisor will restart cores, draining old conns).
    // Anything not in the effective prefix gets REJECT when the group has it.
    for slot in 1..=4u8 {
        if slot <= effective_end {
            continue;
        }
        let idx = (slot - 1) as usize;
        let gname = GROUP_NAMES[idx];
        if let Some(g) = proxies.get(gname) {
            let all: Vec<String> = g.get("all").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
            let now = g.get("now").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if all.iter().any(|n| n == "REJECT") && now != "REJECT" {
                if client.select(gname, "REJECT").await.is_ok() {
                    res.written.push(WrittenBinding { slot, group: gname.to_string(), old_now: now, new_now: "REJECT".into() });
                }
            }
        }
    }
    Ok(res)
}

/// Restores previously saved selections where the controller still shows what
/// we wrote. Failures are reported back as slot numbers.
pub async fn restore_bindings(controller_url: &str, secret: &str, written: &[WrittenBinding]) -> Vec<String> {
    let mut failures = Vec::new();
    if written.is_empty() {
        return failures;
    }
    let Ok(client) = ClashClient::new(controller_url, secret) else {
        return vec!["无法连接控制器".into()];
    };
    let Ok(p) = client.proxies().await else {
        return vec!["无法连接控制器".into()];
    };
    let proxies = p.get("proxies").cloned().unwrap_or(Value::Null);
    for w in written.iter().rev() {
        let cur = proxies.get(&w.group).and_then(|g| g.get("now")).and_then(|v| v.as_str()).unwrap_or("");
        if cur != w.new_now {
            continue;
        }
        if w.old_now.is_empty() || w.old_now == "REJECT" {
            let _ = client.select(&w.group, "REJECT").await;
            continue;
        }
        if client.select(&w.group, &w.old_now).await.is_err() {
            failures.push(format!("P{}（{}）无法恢复原选择「{}」，请手动核对", w.slot, w.group, w.old_now));
            continue;
        }
        let ok = match client.proxies().await {
            Ok(pp) => pp.get("proxies").and_then(|x| x.get(&w.group)).and_then(|g| g.get("now")).and_then(|v| v.as_str()).map(|s| s == w.old_now).unwrap_or(false),
            Err(_) => false,
        };
        if !ok {
            failures.push(format!("P{}（{}）恢复原选择「{}」后读回不一致，请手动核对", w.slot, w.group, w.old_now));
        }
    }
    failures
}

// ---------------------------------------------------------------------------
// Background monitor: low-frequency refresh + automatic binding recovery
// ---------------------------------------------------------------------------

/// Serializes Clash auto-recovery with active apply/stop/rollback by sharing
/// the caller's operation lock. The lock is held across the whole monitor tick
/// so checks and writes cannot interleave with a user apply.
pub fn spawn_monitor<F>(
    state: std::sync::Arc<ClashState>,
    paths: config::AppPaths,
    op_lock: std::sync::Arc<Mutex<()>>,
    get_secret: F,
) where
    F: Fn() -> Option<String> + Send + 'static,
{
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(4200));
        let secret = get_secret().unwrap_or_default();
        let _guard = op_lock.lock().unwrap_or_else(|e| e.into_inner());
        tauri::async_runtime::block_on(monitor_tick(&state, &paths, &secret));
    });
}

/// Sends the Clash pause guard / verification invalidation request to the
/// local EmbyBond core. Best-effort: no core (cache-only/off) is a no-op.
pub async fn sync_core_control(mode: &str, paused: bool, invalidate_verification: bool) {
    if !(mode == config::MODE_AGG_CACHE || mode == config::MODE_AGG_ONLY) {
        return;
    }
    let port = config::bond_port_for_mode(mode);
    let url = format!("http://127.0.0.1:{}/__embybond/control", port);
    let body = json!({
        "clash_paused": paused,
        "invalidate_verification": invalidate_verification,
        "reason": if paused { "P1 节点不可用：已阻止新聚合会话，当前播放连接尽量保持" } else { "" },
    });
    let _ = crate::supervisor::local_http_client()
        .post(&url)
        .timeout(Duration::from_millis(700))
        .json(&body)
        .send()
        .await;
}

/// 一轮后台监控。优先级：
/// 1. 已应用配置使用 Clash 聚合：刷新并自动恢复绑定（会写 Clash 选择）；
/// 2. 尚无已应用的 Clash 聚合配置，但本次会话做过“测试连接”：按探测草稿做
///    只读刷新（probe_view 不写选择），保持扩展组/节点列表可见；
/// 3. 其余情况：返回“尚未应用配置”或“不需要 Clash 控制器”的占位视图。
pub async fn monitor_tick(state: &ClashState, paths: &config::AppPaths, secret: &str) {
    let store = config::load_store(paths);
    let applied_clash = store
        .applied
        .as_ref()
        .filter(|a| a.needs_bond() && a.connection_mode == config::CONN_CLASH);
    if let Some(applied) = applied_clash {
        let view = refresh_and_recover(&applied.controller_url, secret, applied).await;
        state.set(view);
        return;
    }
    if let Some(draft) = state.probe_draft() {
        if draft.needs_bond() && draft.connection_mode == config::CONN_CLASH {
            let view = probe_view(&draft.controller_url, secret, &draft).await;
            state.set(view);
            return;
        }
    }
    match store.applied {
        None => {
            state.set(ClashView {
                state: "unconfigured".into(),
                message: "尚未应用配置".into(),
                checked_at: now_unix(),
                ..ClashView::default()
            });
        }
        Some(applied) => {
            state.set(ClashView {
                state: "disabled".into(),
                message: if applied.needs_bond() { "当前为手动 SOCKS5 端口模式，不使用 Clash 控制器".into() } else { "当前模式不需要 Clash 出口".into() },
                controller_url: applied.controller_url.clone(),
                checked_at: now_unix(),
                ..ClashView::default()
            });
        }
    }
}

/// One refresh cycle: probe controller, verify/recover bindings for the
/// applied settings. Existing playback is never interrupted here; if P1's
/// node disappears the group is pointed at REJECT and the view reports that
/// new aggregation is paused.
pub async fn refresh_and_recover(controller_url: &str, secret: &str, applied: &Settings) -> ClashView {
    let now = now_unix();
    let client = match ClashClient::new(controller_url, secret) {
        Ok(c) => c,
        Err(e) => {
            return ClashView { state: "invalid_url".into(), message: e.zh(controller_url), controller_url: controller_url.to_string(), checked_at: now, ..ClashView::default() };
        }
    };
    let version = match client.version().await {
        Ok(v) => v.get("version").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        Err(e) => {
            let st = if matches!(e, ClashErr::Unauthorized) { "unauthorized" } else { "unreachable" };
            let mut v = ClashView { state: st.into(), message: e.zh(&client.url), controller_url: controller_url.to_string(), checked_at: now, ..ClashView::default() };
            if st == "unreachable" {
                v.message = format!("{}（若正在播放：保持当前播放不重启，等待 Clash 恢复）", v.message);
            }
            return v;
        }
    };
    let proxies = match client.proxies().await {
        Ok(p) => p.get("proxies").cloned().unwrap_or(Value::Null),
        Err(e) => {
            return ClashView { state: "unreachable".into(), message: e.zh(&client.url), version, controller_url: controller_url.to_string(), checked_at: now, ..ClashView::default() };
        }
    };

    let mut configured: HashMap<u8, String> = HashMap::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut paused = false;
    let mut binding_changed = false;
    let mut recovered_slots: Vec<u8> = Vec::new();

    for e in applied.enabled_exits() {
        let idx = (e.slot - 1) as usize;
        let gname = GROUP_NAMES[idx];
        let Some(g) = proxies.get(gname) else { continue };
        let all: Vec<String> = g.get("all").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        if all.len() <= 1 && all.iter().all(|n| n == "REJECT") {
            warnings.push(format!("{} 暂无可用节点（仅 REJECT），等待 Provider/订阅加载", gname));
            configured.insert(e.slot, e.node.clone());
            if e.slot == 1 {
                paused = true;
            }
            continue;
        }
        let now_sel = g.get("now").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let cands = concrete_candidates(&proxies, &all);
        let available = all.iter().any(|n| n == &e.node) && cands.iter().any(|n| n == &e.node);
        if available {
            configured.insert(e.slot, e.node.clone());
            if now_sel != e.node {
                // Daily recovery: re-write and read back.
                if client.select(gname, &e.node).await.is_ok() {
                    binding_changed = true;
                    let ok = match client.proxies().await {
                        Ok(pp) => pp.get("proxies").and_then(|x| x.get(gname)).and_then(|gg| gg.get("now")).and_then(|v| v.as_str()).map(|s| s == e.node.as_str()).unwrap_or(false),
                        Err(_) => false,
                    };
                    if ok {
                        recovered_slots.push(e.slot);
                        warnings.push(format!("已自动恢复 {} 的选中项为「{}」", gname, e.node));
                    } else {
                        warnings.push(format!("{} 自动恢复「{}」后读回不一致", gname, e.node));
                        if e.slot == 1 {
                            paused = true;
                            // Never let an existing/new connection keep using a
                            // silent substitute: point P1 at REJECT as well.
                            let _ = client.select(gname, "REJECT").await;
                            binding_changed = true;
                        }
                    }
                } else {
                    warnings.push(format!("{} 自动恢复「{}」失败", gname, e.node));
                    if e.slot == 1 {
                        paused = true;
                        let _ = client.select(gname, "REJECT").await;
                        binding_changed = true;
                    }
                }
            }
        } else {
            // Configured node is gone from the group. Mihomo may have fallen
            // back to another member; never allow silent substitution.
            configured.insert(e.slot, e.node.clone());
            if now_sel != "REJECT" && all.iter().any(|n| n == "REJECT") {
                if client.select(gname, "REJECT").await.is_ok() {
                    binding_changed = true;
                }
            }
            if e.slot == 1 {
                paused = true;
                warnings.push(format!("P1 节点「{}」不可用：已暂停新聚合（当前播放不中断；请选择可用节点后重新应用）", e.node));
            } else {
                warnings.push(format!("P{} 节点「{}」不可用：请重排线路或重新选择节点后重新应用；不会再使用被替换的节点", e.slot, e.node));
            }
        }
    }

    let mut proxies = proxies;
    // Re-read the controller after any recovery write to confirm the actual
    // binding of every line we touched (not just the optimistic read-back).
    if !recovered_slots.is_empty() {
        if let Ok(pp) = client.proxies().await {
            if let Some(p2) = pp.get("proxies").cloned() {
                proxies = p2;
                for slot in &recovered_slots {
                    let idx = (*slot - 1) as usize;
                    if idx >= GROUP_NAMES.len() {
                        continue;
                    }
                    let gname = GROUP_NAMES[idx];
                    let want = applied.exits.iter().find(|x| x.slot == *slot).map(|x| x.node.clone()).unwrap_or_default();
                    let got = proxies.get(gname).and_then(|g| g.get("now")).and_then(|v| v.as_str()).unwrap_or("");
                    if got != want {
                        warnings.push(format!("复核 {} 实际绑定为「{}」，与配置「{}」不一致", gname, got, want));
                        binding_changed = true;
                        if *slot == 1 {
                            paused = true;
                            let _ = client.select(gname, "REJECT").await;
                        }
                    }
                }
            }
        }
    }

    // Pause guard is a real control signal to EmbyBond, not just UI state:
    // blocked new sessions when P1 is unavailable, and invalidate short-term
    // verification evidence whenever node bindings actually changed.
    sync_core_control(&applied.mode, paused, binding_changed).await;

    let evidence = match client.connections().await {
        Ok(c) => exit_evidence_from_connections(&c),
        Err(_) => HashMap::new(),
    };
    let mut view = build_view(&proxies, &version, controller_url, applied.listener_base_port, &configured, &evidence);
    view.warnings = warnings;
    view.paused = paused;
    if paused {
        view.message = "P1 节点不可用，已暂停新聚合；请选择可用节点后重新应用".into();
    } else if view.state == "ok" && !view.warnings.is_empty() {
        view.message = "已连接 Clash，扩展组就绪（有提示，见下方）".into();
    }
    // Exit verification hint per line.
    for g in view.groups.iter_mut() {
        if g.exit_evidence == "未核实" && g.binding_ok == Some(true) && g.entry_ok == Some(true) {
            g.exit_evidence = "未核实（绑定已读回、SOCKS5 入口握手成功；尚无经该组的连接可核对真实出口）".into();
        }
    }
    // If the controller is up but the effective entry listeners are not
    // answering, mention the extension may not be applied in the active profile.
    if view.state == "ok" {
        let dead_entries: Vec<String> = view
            .groups
            .iter()
            .filter(|g| g.exists && g.entry_ok == Some(false))
            .map(|g| format!("{}:{}", g.group, g.entry_port))
            .collect();
        if !dead_entries.is_empty() {
            view.warnings.push(format!("以下扩展入口未监听：{}（扩展脚本可能未应用于当前配置，或 Clash 未重启加载）", dead_entries.join("、")));
        }
    }
    view
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn fake_controller() -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { break };
                let mut reader = BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                loop {
                    let mut h = String::new();
                    match reader.read_line(&mut h) {
                        Ok(0) => break,
                        Ok(_) => {
                            if h == "\r\n" || h == "\n" {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                let path = line.split_whitespace().nth(1).unwrap_or("").split('?').next().unwrap_or("");
                let (status, body) = match path {
                    "/version" => ("200 OK", r#"{"version":"v1.19.35-test"}"#.to_string()),
                    "/proxies" => ("200 OK", fake_proxies().to_string()),
                    "/connections" => ("200 OK", r#"{"connections":[]}"#.to_string()),
                    _ => ("404 Not Found", "{}".to_string()),
                };
                let resp = format!(
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    status,
                    body.len(),
                    body
                );
                let _ = s.write_all(resp.as_bytes());
                let _ = s.flush();
            }
        });
        (format!("http://{}", addr), handle)
    }

    fn fake_proxies() -> Value {
        let group = |name: &str| {
            let mut all = vec![name.to_string()];
            all.push("REJECT".to_string());
            all.push("🇭🇰 香港 | V1 | 01 - Test".to_string());
            all.push("🇯🇵 日本 | V1 | 02 - Test".to_string());
            json!({ "type": "Selector", "now": name, "all": all })
        };
        json!({
            "proxies": {
                "EmbyBond-P1": group("REJECT"),
                "EmbyBond-P2": group("REJECT"),
                "EmbyBond-P3": group("REJECT"),
                "EmbyBond-P4": group("REJECT"),
                "REJECT": { "type": "Reject" },
                "🇭🇰 香港 | V1 | 01 - Test": { "type": "Vless" },
                "🇯🇵 日本 | V1 | 02 - Test": { "type": "Hysteria2" }
            }
        })
    }

    fn temp_paths(tag: &str) -> config::AppPaths {
        let dir = std::env::temp_dir().join(format!("embybond-clash-test-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        config::AppPaths { data_dir: dir }
    }

    fn clash_draft(url: &str) -> Settings {
        let mut d = Settings::default();
        d.emby_url = "https://wmp.example.com".into();
        d.controller_url = url.to_string();
        d.listener_base_port = 27890;
        d.exits[0].node = "🇭🇰 香港 | V1 | 01 - Test".into();
        d.normalize();
        d
    }

    /// 回归：只保存草稿、未点“应用配置”时，后台监控不得把“测试连接”读到的
    /// 扩展组/节点列表覆盖成“尚未应用配置”。
    #[test]
    fn monitor_keeps_draft_probe_view_when_not_applied() {
        let (url, _h) = fake_controller();
        let paths = temp_paths("draft-probe");
        let draft = clash_draft(&url);
        config::save_store(
            &paths,
            &config::SettingsStore { version: 0, applied: None, draft: Some(draft.clone()) },
        )
        .unwrap();

        let st = ClashState::new();
        let view = tauri::async_runtime::block_on(probe_view(&url, "", &draft));
        assert_eq!(view.state, "ok");
        assert_eq!(view.groups.len(), 4);
        assert_eq!(view.groups[0].candidates.len(), 2);
        st.set_probed(view, Some(draft.clone()));

        // 模拟监控线程连续多轮刷新
        for _ in 0..3 {
            tauri::async_runtime::block_on(monitor_tick(&st, &paths, ""));
            let cur = st.snapshot();
            assert_eq!(cur.state, "ok", "unexpected view: {}", cur.message);
            assert_eq!(cur.groups.len(), 4);
            assert_eq!(cur.groups[0].candidates.len(), 2);
            assert_eq!(cur.groups[0].configured.as_deref(), Some("🇭🇰 香港 | V1 | 01 - Test"));
        }

        // 保存草稿改选节点后，探测快照随之更新
        let mut edited = draft.clone();
        edited.exits[0].node = "🇯🇵 日本 | V1 | 02 - Test".into();
        st.sync_probe_draft(&edited);
        tauri::async_runtime::block_on(monitor_tick(&st, &paths, ""));
        let cur = st.snapshot();
        assert_eq!(cur.state, "ok");
        assert_eq!(cur.groups[0].configured.as_deref(), Some("🇯🇵 日本 | V1 | 02 - Test"));
        assert_eq!(cur.groups[0].node_available, Some(true));
        assert_eq!(cur.groups[0].binding_ok, Some(false));

        // 应用成功（或切离 Clash 聚合模式）后清空探测态，才回到未配置占位
        st.clear_probe();
        tauri::async_runtime::block_on(monitor_tick(&st, &paths, ""));
        assert_eq!(st.snapshot().state, "unconfigured");
    }

    /// 草稿探测态下控制器断开时，监控要如实变为 unreachable，而不是保留过期 ok
    /// 或显示“尚未应用配置”。
    #[test]
    fn monitor_reports_unreachable_when_controller_down() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = listener.local_addr().unwrap().port();
        drop(listener);
        let dead_url = format!("http://127.0.0.1:{}", dead_port);

        let paths = temp_paths("down");
        let draft = clash_draft(&dead_url);
        config::save_store(
            &paths,
            &config::SettingsStore { version: 0, applied: None, draft: Some(draft.clone()) },
        )
        .unwrap();

        let st = ClashState::new();
        st.set_probed(
            ClashView { state: "ok".into(), checked_at: now_unix(), ..ClashView::default() },
            Some(draft),
        );
        tauri::async_runtime::block_on(monitor_tick(&st, &paths, ""));
        assert_eq!(st.snapshot().state, "unreachable");
    }

    /// 切到“只缓存/关闭”等不需要 Clash 的模式后保存草稿，探测态应被丢弃。
    #[test]
    fn sync_probe_draft_drops_when_draft_leaves_clash_mode() {
        let paths = temp_paths("leave");
        let draft = clash_draft("http://127.0.0.1:9097");
        config::save_store(
            &paths,
            &config::SettingsStore { version: 0, applied: None, draft: Some(draft.clone()) },
        )
        .unwrap();
        let st = ClashState::new();
        st.set_probed(ClashView { state: "ok".into(), ..ClashView::default() }, Some(draft.clone()));

        let mut off = draft.clone();
        off.mode = config::MODE_OFF.to_string();
        st.sync_probe_draft(&off);
        assert!(st.probe_draft().is_none());
        tauri::async_runtime::block_on(monitor_tick(&st, &paths, ""));
        assert_eq!(st.snapshot().state, "unconfigured");
    }
}