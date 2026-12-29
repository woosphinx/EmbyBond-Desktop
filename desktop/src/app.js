/* EmbyBond Desktop frontend — vanilla JS, no bundler. Uses the Tauri global
 * IPC bridge (withGlobalTauri) only; no fs/shell/network plugin access. */
(function () {
  "use strict";
  const T = window.__TAURI__;
  const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  const MODE_LABEL = {
    aggregate_cache: "聚合 + 缓存",
    aggregate: "只聚合",
    cache: "只缓存",
    off: "两者关闭",
  };
  const PHASE_LABEL = {
    stopped: "已停止",
    starting: "启动中",
    ready: "运行中",
    degraded: "运行中（降级）",
    stopping: "停止中",
    failed: "启动失败",
  };
  const PHASE_CLASS = { stopped: "", starting: "info", ready: "ok", degraded: "warn", stopping: "info", failed: "err" };
  const CLASH_LABEL = {
    unconfigured: "未配置",
    disabled: "不适用",
    ok: "已连接",
    script_missing: "缺少扩展脚本",
    partial_script: "扩展不完整",
    waiting_nodes: "等待节点加载",
    unreachable: "控制器离线",
    unauthorized: "鉴权失败",
    invalid_url: "地址无效",
  };
  const CLASH_CLASS = {
    ok: "ok",
    disabled: "",
    unconfigured: "",
    waiting_nodes: "warn",
    unreachable: "warn",
    unauthorized: "err",
    script_missing: "err",
    partial_script: "err",
    invalid_url: "err",
  };
  // 这些状态说明“控制器地址 + 密钥”已经通过验证（扩展是否就绪是下一步的事）
  const CONTROLLER_OK_STATES = ["ok", "script_missing", "partial_script", "waiting_nodes"];

  const CACHE_STATE_LABEL = {
    service_stopped: "服务已停止",
    waiting_playback: "等待播放",
    building: "正在建立预读保护",
    accelerating: "缓存预读中（保护缓冲尚未满）",
    sufficient: "预读充足（已建立保护）",
    upstream_error_using_cache: "上游异常，正在使用缓存兜底",
    upstream_reconnecting: "上游重连中",
    not_using_cache: "未使用缓存（透传 / 不可缓存）",
    idle: "等待播放",
    filling: "正在预读缓存",
    full: "缓存已充足",
  };
  const CACHE_STATE_CLASS = {
    sufficient: "ok",
    building: "info",
    accelerating: "info",
    upstream_error_using_cache: "warn",
    upstream_reconnecting: "warn",
    not_using_cache: "warn",
    waiting_playback: "",
    service_stopped: "",
  };

  const PAGE_META = {
    overview: ["概览", "服务与播放状态"],
    settings: ["设置", "服务器、线路、缓存与调度"],
    history: ["播放记录", "最近 20 次有效播放摘要"],
    diagnostics: ["诊断", "核心进程、技术数据与运行日志"],
    guide: ["配置引导", "三步完成首次配置"],
  };
  const TARGET_LABEL = { moderate: "稳健", balanced: "均衡", fast: "极速" };
  const TARGET_HINT = {
    moderate: "稳健：目标倍率较低，优先节省线路流量，适合线路带宽充裕时。",
    balanced: "均衡：在连续播放与流量消耗之间取平衡，推荐大多数情况使用。",
    fast: "极速：缓存不足时更积极地启用多线路预读，适合高码率或高延迟线路。",
  };
  const CORE_VERSION_LABEL = "EmbyBond 0.5.20 · EBCache 0.3.2";

  const state = {
    bootstrap: null,
    store: { version: 0, applied: null, draft: null },
    draft: null,
    localErrors: [],
    clash: null,
    status: null,
    statusStale: false,
    showP34: false,
    saveTimer: null,
    pollBusy: false,
    lastPoll: 0,
    confirmCb: null,
    lastScript: { full: "", snippet: "" },
    history: { data: null, loading: false, lastLoad: 0, error: null, expanded: null },
    wizard: null,
    applying: false,
    settingsSection: "server",
    scrollByTab: {},
    schedOpen: false,
    logs: [],
  };

  // ------------------------------------------------------------------ utils
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function fmtBytes(n) {
    n = Number(n || 0);
    if (!isFinite(n) || n === 0) return "0 B";
    const u = ["B", "KiB", "MiB", "GiB", "TiB"];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n.toFixed(0) : n.toFixed(n >= 100 ? 1 : 2)) + " " + u[i];
  }
  function fmtMbps(v) {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return "0.0 Mbps";
    return n.toFixed(n >= 100 ? 0 : 1) + " Mbps";
  }
  function parseDateMs(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") {
      if (!isFinite(v) || v <= 0) return null;
      return v > 1e12 ? v : v * 1000;
    }
    const s = String(v).trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (!isFinite(n) || n <= 0) return null;
      return n > 1e12 ? n : n * 1000;
    }
    if (/^0001-01-01/.test(s)) return null;
    const d = new Date(s);
    const ms = d.getTime();
    return isFinite(ms) ? ms : null;
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function fmtLocalTime(v, withDate) {
    const ms = parseDateMs(v);
    if (ms == null) return "时间未知";
    const d = new Date(ms);
    if (isNaN(d.getTime())) return "时间未知";
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    if (withDate === false) return time;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time}`;
  }
  function fmtTime(ts) { return fmtLocalTime(ts, true); }
  function toast(msg, isErr) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast show" + (isErr ? " err" : "");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = "toast"; }, isErr ? 5200 : 3200);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function showConfirm(title, text, cb) {
    $("#confirm-title").textContent = title;
    $("#confirm-text").textContent = text;
    state.confirmCb = cb;
    $("#modal-confirm").classList.add("show");
  }
  function closeConfirm() {
    $("#modal-confirm").classList.remove("show");
    state.confirmCb = null;
  }

  // ------------------------------------------------------------------ draft
  function normalizeExits(exits) {
    const out = [];
    for (let i = 1; i <= 4; i++) {
      const e = (exits || []).find((x) => Number(x.slot) === i) || {};
      out.push({
        slot: i,
        enabled: !!e.enabled,
        node: e.node || "",
        manual_socks: e.manual_socks || "",
      });
    }
    return out;
  }
  function cloneSettings(s) {
    const d = JSON.parse(JSON.stringify(s || {}));
    d.exits = normalizeExits(d.exits);
    d.media_hosts = d.media_hosts || [];
    return d;
  }
  function localValidate(d) {
    const errs = [];
    if (!d) return errs;
    const needsBond = d.mode === "aggregate_cache" || d.mode === "aggregate";
    const needsCache = d.mode === "aggregate_cache" || d.mode === "cache";
    if (d.mode !== "off" && !(d.emby_url || "").trim()) errs.push("请填写 Emby 服务器地址");
    if (needsBond) {
      if (!(d.media_hosts || []).filter((h) => h.trim()).length) errs.push("请填写媒体主机白名单（高级设置中）");
      const enabled = d.exits.filter((e) => e.enabled);
      if (!enabled.length) errs.push("至少启用 P1 一条线路");
      let expect = 1;
      for (const e of enabled) { if (e.slot !== expect) { errs.push("线路必须从 P1 开始连续启用"); break; } expect++; }
      if (d.connection_mode === "clash") {
        const seen = new Set();
        for (const e of enabled) {
          if (!e.node) errs.push(`P${e.slot} 尚未选择 Clash 节点`);
          else if (seen.has(e.node)) errs.push(`节点「${e.node}」被重复选择`);
          seen.add(e.node);
        }
      } else {
        const seen = new Set();
        for (const e of enabled) {
          const v = (e.manual_socks || "").trim();
          if (!v) errs.push(`P${e.slot} 尚未填写本地 SOCKS5 地址`);
          else if (!/^[A-Za-z0-9.\-]+:\d+$/.test(v)) errs.push(`P${e.slot} 的 SOCKS5 地址格式应为 host:port`);
          else if (seen.has(v)) errs.push(`多条线路填写了同一个 SOCKS5 地址 ${v}`);
          seen.add(v);
        }
      }
    }
    if (needsCache && ![256, 512, 1024, 2048].includes(Number(d.cache_capacity_mib))) errs.push("缓存容量只能为 256/512/1024/2048 MiB");
    return errs;
  }
  function settingsComparable(d) {
    if (!d) return "";
    return JSON.stringify({
      mode: d.mode || "",
      connection_mode: d.connection_mode || "",
      emby_url: d.emby_url || "",
      controller_url: d.controller_url || "",
      listener_base_port: Number(d.listener_base_port || 17890),
      cache_capacity_mib: Number(d.cache_capacity_mib || 512),
      cache_mode: d.cache_mode || "hybrid",
      media_hosts: (d.media_hosts || []).map((x) => String(x || "").trim()).filter(Boolean),
      target_mode: d.target_mode || "balanced",
      allocation_mode: d.allocation_mode || "supplement",
      autostart: !!d.autostart,
      exits: normalizeExits(d.exits).map((e) => [e.slot, !!e.enabled, e.node || "", (e.manual_socks || "").trim()]),
    });
  }
  function isDraftDirty() {
    const applied = state.store && state.store.applied;
    if (!applied) return true;
    return settingsComparable(state.draft) !== settingsComparable(applied);
  }
  function renderApplyBar() {
    const btn = $("#btn-apply");
    const hint = $("#apply-dirty-hint");
    if (!btn) return;
    const dirty = isDraftDirty();
    const hasApplied = !!(state.store && state.store.applied);
    btn.disabled = state.applying || !dirty;
    btn.textContent = state.applying ? "正在应用…" : (hasApplied && !dirty ? "已应用" : "应用并重启");
    if (hint) {
      hint.textContent = dirty ? "存在未应用的更改" : (hasApplied ? "当前配置已生效" : "完成配置后应用");
      hint.style.color = dirty ? "var(--warn)" : "var(--text-2)";
    }
  }
  function scheduleDraftSave() {
    state.localErrors = localValidate(state.draft);
    if (state.wizard) state.wizard.finalOk = false;
    renderErrors();
    renderApplyBar();
    $("#draft-state").textContent = "草稿有改动，正在保存…";
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveDraftNow, 700);
  }
  async function saveDraftNow() {
    if (!state.draft) return;
    try {
      const res = await invoke("save_draft", { draft: state.draft });
      state.store = res.store;
      state.localErrors = res.errors || [];
      renderErrors();
      renderApplyBar();
      $("#draft-state").textContent = "草稿已保存 " + fmtLocalTime(Date.now(), false);
    } catch (e) {
      toast("保存草稿失败：" + e, true);
    }
  }

  // ------------------------------------------------------------------ tabs
  function switchTab(name) {
    const cur = $(".tabpane.active");
    const main = $("#main-scroll");
    if (cur && main && cur.id !== "pane-" + name) state.scrollByTab[cur.id] = main.scrollTop;
    $$(".tabpane").forEach((p) => p.classList.toggle("active", p.id === "pane-" + name));
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.nav === name));
    const meta = PAGE_META[name] || PAGE_META.overview;
    const title = $("#page-title"); if (title) title.textContent = meta[0];
    const sub = $("#page-sub"); if (sub) sub.textContent = meta[1];
    const guideBtn = $("#btn-open-guide"); if (guideBtn) guideBtn.classList.toggle("active", name === "guide");
    try { if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name); } catch (e) { /* ignore */ }
    if (name === "guide" && state.draft && state.wizard) {
      syncWizardInputsFromDraft();
      renderWizard();
    } else if (name === "settings" && state.draft) {
      syncAdvancedFromDraft();
    } else if (name === "history") {
      loadPlaybackHistory(true);
    }
    if (main) main.scrollTop = state.scrollByTab["pane-" + name] || 0;
  }
  function switchSettingsSection(name) {
    state.settingsSection = name;
    $$(".subnav-item").forEach((b) => b.classList.toggle("active", b.dataset.set === name));
    $$(".set-pane").forEach((p) => p.classList.toggle("active", p.id === "set-" + name));
  }
  function isGuideActive() {
    const p = $("#pane-guide");
    return !!(p && p.classList.contains("active"));
  }

  // ------------------------------------------------------------------ config rendering
  function renderErrors() {
    const box = $("#apply-result");
    const errs = state.localErrors || [];
    if (state.errorsOverride) { box.innerHTML = state.errorsOverride; }
    else if (errs.length) {
      box.innerHTML = `<span class="pill err">草稿有 ${errs.length} 个问题</span> <span class="muted">${esc(errs[0])}</span>`;
    } else {
      box.innerHTML = `<span class="pill ok">校验通过</span>`;
    }
    const slots = { emby: [], hosts: [], exits: [], cache: [] };
    for (const e of errs) {
      if (/Emby 服务器/.test(e)) slots.emby.push(e);
      else if (/媒体主机/.test(e)) slots.hosts.push(e);
      else if (/缓存/.test(e)) slots.cache.push(e);
      else slots.exits.push(e);
    }
    const setSlot = (id, arr) => { const el = $(id); if (el) el.textContent = arr.join("；"); };
    setSlot("#err-emby", slots.emby);
    setSlot("#err-hosts", slots.hosts);
    setSlot("#err-exits", slots.exits);
    setSlot("#err-cache", slots.cache);
  }
  function renderStaticFromDraft() {
    const d = state.draft;
    const setVal = (id, v) => { const el = $(id); if (el) el.value = v; };
    setVal("#f-emby-url", d.emby_url || "");
    setVal("#f-controller-url", d.controller_url || "");
    setVal("#f-port-base", d.listener_base_port || 17890);
    setVal("#f-capacity", String(d.cache_capacity_mib || 512));
    setVal("#f-cache-mode", d.cache_mode || "hybrid");
    setVal("#f-media-hosts", (d.media_hosts || []).join("\n"));
    setVal("#f-target-mode", d.target_mode || "balanced");
    setVal("#f-allocation-mode", d.allocation_mode || "supplement");
    setVal("#g-capacity", String(d.cache_capacity_mib || 512));
    setVal("#g-cache-mode", d.cache_mode || "hybrid");
    const auto = $("#f-autostart"); if (auto) auto.checked = !!d.autostart;
    $$("#modecards .modecard").forEach((c) => c.classList.toggle("active", c.dataset.mode === d.mode));
    $$("#conn-seg button").forEach((b) => b.classList.toggle("active", b.dataset.conn === d.connection_mode));
    $$("#target-seg button").forEach((b) => b.classList.toggle("active", b.dataset.target === (d.target_mode || "balanced")));
    $$("#alloc-seg button").forEach((b) => b.classList.toggle("active", b.dataset.alloc === (d.allocation_mode || "supplement")));
    $$("#g-target-seg button").forEach((b) => b.classList.toggle("active", b.dataset.gtarget === (d.target_mode || "balanced")));
    $$("#g-alloc-seg button").forEach((b) => b.classList.toggle("active", b.dataset.galloc === (d.allocation_mode || "supplement")));
    const th = $("#target-hint"); if (th) th.textContent = TARGET_HINT[d.target_mode || "balanced"];
    const panelClash = $("#panel-clash"); if (panelClash) panelClash.classList.toggle("hidden", d.connection_mode !== "clash");
    const panelManual = $("#panel-manual"); if (panelManual) panelManual.classList.toggle("hidden", d.connection_mode !== "manual");
    const mhGroup = $("#media-hosts-group"); if (mhGroup) mhGroup.classList.toggle("hidden", d.mode === "off");
    const ch = $("#conn-hint");
    if (ch) ch.textContent = d.connection_mode === "clash"
      ? "由 Clash Verge 自动分配节点：桌面端读取专属策略组、写入所选节点并读回校验。"
      : "手动模式不访问 Clash 控制器，直接使用你填写的本地 SOCKS5 入口。";
    const base = Number(d.listener_base_port || 17890);
    const ph = $("#port-hint"); if (ph) ph.textContent = `实际监听 127.0.0.1:${base + 1} ~ ${base + 4}`;
    const exWrap = $("#exits-table-wrap"); if (exWrap) exWrap.classList.toggle("hidden", d.connection_mode !== "clash");
    renderEmbyHint();
    renderSecretState();
  }
  function renderEmbyHint() {
    const d = state.draft;
    const box = $("#emby-url-hint");
    const needsBond = d.mode === "aggregate_cache" || d.mode === "aggregate";
    if (needsBond) {
      box.textContent = d.mode === "aggregate_cache"
        ? "播放流程：Emby 客户端 → EBCache（127.0.0.1:18096）→ EmbyBond（127.0.0.1:18098，经 P1–P4 出口聚合）→ 原 Emby（必须为 https）。"
        : "只聚合：EmbyBond 直接监听统一入口 127.0.0.1:18096（不依赖 EBCache），播放器继续连接 http://127.0.0.1:18096 即可；原 Emby 必须为 https。";
    } else if (d.mode === "cache") {
      box.textContent = "只缓存：EBCache 监听 127.0.0.1:18096，直接请求原 Emby 地址（不做聚合）。";
    } else {
      box.textContent = "两者关闭：不启动任何核心，本地地址 18096 不可用。";
    }
  }
  function renderSecretState() {
    const has = state.bootstrap && state.bootstrap.has_secret;
    $("#secret-state").textContent = has ? "已保存密钥（Windows 凭据管理器）；如需更换请填写新值后测试连接或应用" : "尚未保存密钥（若 Clash 未设置 secret 可留空）";
    $("#f-secret").placeholder = has ? "已保存（留空表示继续使用已保存密钥）" : "未设置 secret 可留空";
    const gs = $("#g-secret-state");
    if (gs) gs.textContent = has ? "已保存密钥（Windows 凭据管理器），密钥栏留空即可继续使用；如需更换请粘贴新的密钥。" : "尚未保存密钥；如果 Clash 里的密钥是空的，这一栏可以留空。";
    const gsec = $("#g-secret");
    if (gsec) gsec.placeholder = has ? "已保存（留空继续使用已保存密钥）" : "粘贴 Clash 里的密钥 / Secret（未设置可留空）";
  }

  function groupViewFor(slot) {
    const v = state.clash || (state.status && state.status.clash);
    if (!v || !v.groups) return null;
    return v.groups.find((g) => Number(g.slot) === Number(slot)) || null;
  }
  function clashBadges(g) {
    if (!g || !g.exists) return `<span class="badge err">未检测到 ${esc("EmbyBond-P" + g?.slot || "")}</span>`;
    const out = [];
    if (g.type_ok) out.push(`<span class="badge ${g.binding_ok === true ? "ok" : g.binding_ok === false ? "warn" : ""}">组选中：${esc(g.now || "?")}</span>`);
    else out.push(`<span class="badge err">组类型异常</span>`);
    if (g.configured && g.node_available === false) out.push(`<span class="badge err">已选节点不在组内</span>`);
    if (g.entry_ok === true) out.push(`<span class="badge ok">入口握手 OK</span>`);
    else if (g.entry_ok === false) out.push(`<span class="badge err">入口未监听</span>`);
    if (g.exit_verified) out.push(`<span class="badge ok">出口已核实</span>`);
    return out.join(" ");
  }

  function renderExits() {
    const d = state.draft;
    const base = Number(d.listener_base_port || 17890);
    // --- clash table
    const tbC = $("#exits-clash tbody");
    let htmlC = "";
    const v = state.clash || (state.status && state.status.clash);
    const viewOk = v && v.groups && v.groups.length;
    d.exits.forEach((e, idx) => {
      const g = groupViewFor(e.slot);
      const port = base + e.slot;
      const isP34 = e.slot >= 3;
      const hide = isP34 && !state.showP34 && !e.enabled;
      const cands = (g && g.candidates) || [];
      let opts = `<option value="">— 请选择节点 —</option>`;
      let found = false;
      for (const n of cands) {
        if (n === e.node) found = true;
        opts += `<option value="${esc(n)}" ${n === e.node ? "selected" : ""}>${esc(n)}</option>`;
      }
      if (e.node && !found) {
        opts = `<option value="${esc(e.node)}" selected>${esc(e.node)}（当前已选，不在可用列表）</option>` + opts;
      }
      if (!viewOk) {
        opts = e.node
          ? `<option value="${esc(e.node)}" selected>${esc(e.node)}</option>`
          : `<option value="">（先“测试连接 / 读取节点”获取节点列表）</option>`;
      }
      let stateHtml = `<span class="badge">未核对</span>`;
      if (viewOk) {
        if (!g || !g.exists) stateHtml = `<span class="badge err">未检测到策略组</span>`;
        else if (g.configured && g.node_available === false) stateHtml = `<span class="badge err">节点不可用</span>`;
        else if (g.binding_ok === false) stateHtml = `<span class="badge warn">待重新应用</span>`;
        else if (g.type_ok) stateHtml = `<span class="badge ${g.entry_ok === false ? "warn" : "ok"}">${g.entry_ok === false ? "入口未就绪" : "已就绪"}</span>`;
        else stateHtml = `<span class="badge err">策略组异常</span>`;
      }
      htmlC += `<tr class="${hide ? "hidden" : ""}">
        <td><input type="checkbox" data-exit-enable="${e.slot}" ${e.enabled ? "checked" : ""} ${e.slot === 1 ? "disabled title='P1 主线路始终启用；不需要聚合时请切换工作模式'" : ""}/></td>
        <td><b>P${e.slot}</b>${e.slot === 1 ? ' <span class="badge info">主线路</span>' : ""}</td>
        <td><select data-exit-node="${e.slot}">${opts}</select></td>
        <td class="small">${stateHtml}</td>
        <td>
          <button class="btn sm ghost" data-move="${e.slot}" data-dir="-1" ${e.slot === 1 ? "disabled" : ""} title="上移（提高优先级）">↑</button>
          <button class="btn sm ghost" data-move="${e.slot}" data-dir="1" ${e.slot === 4 ? "disabled" : ""} title="下移">↓</button>
        </td>
      </tr>`;
    });
    tbC.innerHTML = htmlC;

    // --- manual table
    const tbM = $("#exits-manual tbody");
    let htmlM = "";
    d.exits.forEach((e) => {
      const isP34 = e.slot >= 3;
      const hide = isP34 && !state.showP34 && !e.enabled;
      htmlM += `<tr class="${hide ? "hidden" : ""}">
        <td><input type="checkbox" data-exit-enable="${e.slot}" ${e.enabled ? "checked" : ""} ${e.slot === 1 ? "disabled" : ""}/></td>
        <td><b>P${e.slot}</b></td>
        <td><input type="text" data-exit-socks="${e.slot}" value="${esc(e.manual_socks || "")}" placeholder="127.0.0.1:${1080 + e.slot - 1}" spellcheck="false"/></td>
        <td>
          <button class="btn sm ghost" data-move="${e.slot}" data-dir="-1" ${e.slot === 1 ? "disabled" : ""}>↑</button>
          <button class="btn sm ghost" data-move="${e.slot}" data-dir="1" ${e.slot === 4 ? "disabled" : ""}>↓</button>
        </td>
      </tr>`;
    });
    tbM.innerHTML = htmlM;
    bindExitControls();
    const p34Enabled = d.exits.some((e) => e.slot >= 3 && e.enabled);
    $("#btn-toggle-p34").textContent = state.showP34 || p34Enabled ? "收起 P3 / P4" : "展开 P3 / P4（3–4 线路）";
  }
  function bindExitControls() {
    $$("[data-exit-enable]").forEach((cb) => {
      cb.onchange = () => {
        const slot = Number(cb.dataset.exitEnable);
        const e = state.draft.exits.find((x) => x.slot === slot);
        if (e) e.enabled = cb.checked;
        scheduleDraftSave();
        renderExits();
      };
    });
    $$("[data-exit-node]").forEach((sel) => {
      sel.onchange = () => {
        const slot = Number(sel.dataset.exitNode);
        const e = state.draft.exits.find((x) => x.slot === slot);
        if (e) e.node = sel.value;
        scheduleDraftSave();
        renderExits();
      };
    });
    $$("[data-exit-socks]").forEach((inp) => {
      inp.oninput = () => {
        const slot = Number(inp.dataset.exitSocks);
        const e = state.draft.exits.find((x) => x.slot === slot);
        if (e) e.manual_socks = inp.value.trim();
        scheduleDraftSave();
      };
    });
    $$("[data-move]").forEach((btn) => {
      btn.onclick = () => {
        const slot = Number(btn.dataset.move);
        const dir = Number(btn.dataset.dir);
        const target = slot + dir;
        if (target < 1 || target > 4) return;
        const arr = state.draft.exits;
        const a = arr.find((x) => x.slot === slot);
        const b = arr.find((x) => x.slot === target);
        const swap = (x, y) => {
          const t = { enabled: x.enabled, node: x.node, manual_socks: x.manual_socks };
          x.enabled = y.enabled; x.node = y.node; x.manual_socks = y.manual_socks;
          y.enabled = t.enabled; y.node = t.node; y.manual_socks = t.manual_socks;
        };
        swap(a, b);
        scheduleDraftSave();
        renderExits();
        renderActionsMeta();
      };
    });
  }

  function renderClashView(v, targetEl, compact) {
    if (!v) { targetEl.innerHTML = `<span class="muted small">尚未核对 Clash 控制器</span>`; return; }
    const cls = CLASH_CLASS[v.state] || "";
    const label = CLASH_LABEL[v.state] || v.state || "未知";
    let html = `<div class="row">
      <span class="pill ${cls}"><span class="dot"></span>${esc(label)}</span>
      ${v.version ? `<span class="small muted">Mihomo/Clash 版本：<span class="mono">${esc(v.version)}</span></span>` : ""}
      ${v.checked_at ? `<span class="small muted clash-checked-at" data-clash-checked="${v.checked_at}">核对时间：${fmtTime(v.checked_at)}</span>` : ""}
    </div>`;
    if (v.message) html += `<div class="small mt8">${esc(v.message)}</div>`;
    if (v.warnings && v.warnings.length) {
      html += `<div class="banner warn mt8"><div><b>线路提示</b><ul>${v.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div></div>`;
    }
    if (!compact && v.groups && v.groups.length) {
      html += `<div class="kv mt8">` + v.groups.map((g) => {
        return `<div class="item">
          <div class="k">${esc(g.group)}（入口 127.0.0.1:${g.entry_port}）</div>
          <div class="v small">${g.exists ? `组选中：${esc(g.now || "?")} · 候选节点 ${g.candidates.length} 个` : "未检测到"}</div>
          <div class="small muted">${esc(g.exit_evidence || "未核实")}</div>
        </div>`;
      }).join("") + `</div>`;
    }
    targetEl.innerHTML = html;
  }

  function renderConfigChrome() {
    const store = state.store || {};
    const applied = store.applied;
    const infoEl = $("#draft-state");
    if (infoEl && applied) {
      const exits = (applied.exits || []).filter((e) => e.enabled).map((e) => "P" + e.slot).join("+");
      infoEl.title = `当前生效：${MODE_LABEL[applied.mode] || applied.mode}，线路 ${exits}，缓存 ${applied.cache_capacity_mib} MiB（${applied.cache_mode}）`;
    }
    renderClashView(state.clash || (state.status && state.status.clash), $("#clash-config-status"), false);
    const clash = state.clash || (state.status && state.status.clash);
    const cp = $("#clash-summary-pill"), ct = $("#clash-summary-text");
    if (cp) {
      const st = clash ? clash.state : "";
      const cls = CLASH_CLASS[st] || "";
      cp.className = "pill " + cls;
      cp.innerHTML = `<span class="dot"></span>${esc(CLASH_LABEL[st] || "未核对")}`;
      if (ct) ct.textContent = st === "ok" ? "Clash Verge 控制器与扩展组已连接" : (clash && clash.message ? clash.message : "点击「重新配置」填写控制器地址与密钥");
    }
    const paths = state.bootstrap && state.bootstrap.paths;
    if (paths) {
      const pathsHtml = `
        <div class="item"><span class="k">数据目录</span><span class="v mono small break">${esc(paths.data_dir)}</span></div>
        <div class="item"><span class="k">EmbyBond 运行配置</span><span class="v mono small break">${esc(paths.bond_config)}</span></div>
        <div class="item"><span class="k">EBCache 运行配置</span><span class="v mono small break">${esc(paths.cache_config)}</span></div>
        <div class="item"><span class="k">EBCache 临时目录</span><span class="v mono small break">${esc(paths.cache_temp)}</span></div>
        <div class="item"><span class="k">核心日志</span><span class="v mono small break">${esc(paths.logs_dir)}</span></div>
        <div class="item"><span class="k">节点流量统计</span><span class="v mono small break">${esc(paths.stats_file)}</span></div>`;
      if ($("#paths-kv")) $("#paths-kv").innerHTML = pathsHtml;
      if ($("#diag-paths")) $("#diag-paths").innerHTML = pathsHtml;
    }
    const sc = state.bootstrap && state.bootstrap.sidecars;
    if (sc && $("#sidecar-hint")) {
      $("#sidecar-hint").innerHTML = `核心组件：EmbyBond ${sc.embybond_found ? '<span class="pill ok">就绪</span>' : '<span class="pill err">缺失</span>'} ` +
        `EBCache ${sc.ebcache_found ? '<span class="pill ok">就绪</span>' : '<span class="pill err">缺失</span>'}`;
    }
    const gv = $("#general-app-version");
    if (gv && state.bootstrap) gv.textContent = "v" + state.bootstrap.app_version;
    const gcv = $("#general-core-version");
    if (gcv) {
      const bi = state.bootstrap && state.bootstrap.build_info;
      if (bi && bi.cores && bi.cores.embybond && bi.cores.ebcache) {
        gcv.textContent = `EmbyBond ${bi.cores.embybond.version || "未知"} · EBCache ${bi.cores.ebcache.version || "未知"}`;
        if (bi.buildType === "development") gcv.textContent += "（开发构建）";
      } else {
        gcv.textContent = CORE_VERSION_LABEL;
      }
    }
  }
  function renderConfig() {
    if (!state.draft) return;
    renderStaticFromDraft();
    renderExits();
    renderConfigChrome();
    renderErrors();
  }
  function renderActionsMeta() { /* reserved */ }

// ------------------------------------------------------------------ overview & diagnostics
  function setPill(el, text, cls) {
    if (!el) return;
    el.className = "pill " + (cls || "");
    el.innerHTML = `<span class="dot"></span>${esc(text)}`;
  }

  function sessionsOf(bond) {
    if (!bond) return { active: [], recent: [] };
    return { active: bond.active_sessions || [], recent: bond.recent_sessions || [] };
  }
  function isProbeLikeSession(s) {
    if (!s) return true;
    if (s.mode === "probe" || s.kind === "probe" || s.metadata || s.is_metadata) return true;
    const range = String(s.range || "");
    const m = /^bytes=(\d+)-(\d+)/i.exec(range);
    if (m) {
      const len = Number(m[2]) - Number(m[1]) + 1;
      if (len > 0 && len <= 65536) return true;
    }
    const delivered = Number(s.delivered_bytes || 0);
    const chunksTotal = Number(s.chunks_total || 0);
    const total = Number(s.total || 0);
    if (delivered <= 1024 && chunksTotal <= 1 && (total <= 1024 || total === 0)) return true;
    if (s.status === "probe" || s.status === "metadata") return true;
    return false;
  }
  function pickMainSession(bond) {
    const { active, recent } = sessionsOf(bond);
    const act = active.filter((s) => s && s.active !== false && !isProbeLikeSession(s));
    if (act.length) {
      const best = act.slice().sort((a, b) => {
        const ax = (a.delivered_bytes || 0) + (a.chunks_ok || 0) * 1024;
        const bx = (b.delivered_bytes || 0) + (b.chunks_ok || 0) * 1024;
        if (bx !== ax) return bx - ax;
        return String(b.started_at || "").localeCompare(String(a.started_at || ""));
      })[0];
      return { sess: best, historical: false, matched: true };
    }
    const rec = recent.filter((s) => s && !isProbeLikeSession(s));
    if (rec.length) {
      const best = rec.slice().sort((a, b) => String(b.started_at || "").localeCompare(String(a.started_at || "")))[0];
      return { sess: best || rec[rec.length - 1], historical: true, matched: true };
    }
    return { sess: null, historical: false, matched: false };
  }

  function gatherMedia(b) {
    const bondFetch = b && b.bond ? b.bond : null;
    const bond = bondFetch && bondFetch.status ? bondFetch.status : null;
    const cacheFetch = b && b.cache ? b.cache : null;
    const cache = cacheFetch && cacheFetch.status ? cacheFetch.status : null;
    const picked = pickMainSession(bond);
    const active = !!(picked.sess && !picked.historical);
    const sess = active ? picked.sess : null;
    const ad = (sess && sess.adaptive) || null;
    const msidBond = sess && sess.media_session_id ? String(sess.media_session_id) : "";
    const msidCache = cache && cache.mediaSessionId ? String(cache.mediaSessionId) : "";
    const sessionMatch = !!(msidBond && msidCache && msidBond === msidCache);
    const bondProtection = ad && ad.cache_feedback_valid && ad.cache_protection_sec != null ? Number(ad.cache_protection_sec) : null;
    return {
      bondFetch, bond, cacheFetch, cache, picked, active, sess, ad,
      msidBond, msidCache, sessionMatch,
      protection: (active && sessionMatch && bondProtection != null) ? bondProtection : null,
    };
  }

  function appliedOrDraft() {
    return (state.store && state.store.applied) || state.draft || {};
  }
  function nodeNameForSlot(slot, app) {
    const g = state.clash && state.clash.groups ? state.clash.groups.find((x) => Number(x.slot) === Number(slot)) : null;
    if (g && g.now && g.now !== "REJECT") return g.now;
    const e = app && app.exits ? app.exits.find((x) => Number(x.slot) === Number(slot)) : null;
    if (!e) return "";
    if (app.connection_mode === "manual") return e.manual_socks || "";
    return e.node || (g && g.configured) || "";
  }

  const EXIT_STATE = {
    working: { label: "工作中", cls: "working" },
    standby: { label: "待命", cls: "standby" },
    verifying: { label: "验证中", cls: "validating" },
    validating: { label: "验证中", cls: "validating" },
    cooldown: { label: "恢复中", cls: "recovering" },
    excluded: { label: "校验未通过", cls: "excluded" },
    disabled: { label: "已关闭", cls: "closed" },
    closed: { label: "已关闭", cls: "closed" },
    fault: { label: "不可用", cls: "unavailable" },
    degraded: { label: "异常", cls: "unavailable" },
    draining: { label: "正在退出", cls: "draining" },
    recovering: { label: "恢复中", cls: "recovering" },
    stale: { label: "状态过期", cls: "stale" },
    unknown: { label: "未知", cls: "standby" },
  };
  function exitDisplayState(adExit, ex, running, configured) {
    if (!configured) return EXIT_STATE.disabled;
    if (!running) return EXIT_STATE.closed;
    const gateState = String((adExit && adExit.gate_state) || (ex && ex.gate_state) || "").toLowerCase();
    if (gateState === "draining") return EXIT_STATE.draining;
    const raw = String((adExit && adExit.state) || (ex && ex.state) || "").toLowerCase();
    const inFlight = Math.max(
      Number((adExit && (adExit.in_flight != null ? adExit.in_flight : adExit.inflight)) || 0),
      Number((ex && ex.in_flight) || 0)
    );
    const exitActive = !!(adExit && adExit.active) || !!(ex && ex.active);
    if (raw === "working") return (exitActive || inFlight > 0) ? EXIT_STATE.working : EXIT_STATE.standby;
    if (raw === "standby") return EXIT_STATE.standby;
    if (raw === "verifying" || raw === "validating") return EXIT_STATE.validating;
    if (raw === "cooldown") return EXIT_STATE.recovering;
    if (raw === "excluded" || raw === "rejected") return EXIT_STATE.excluded;
    if (raw === "disabled") return EXIT_STATE.disabled;
    if (raw === "fault") return EXIT_STATE.fault;
    if (raw === "degraded") return EXIT_STATE.degraded;
    if (raw === "draining") return EXIT_STATE.draining;
    // 核心未给出已知状态时的安全回退：仅用该线路的 active/in_flight 辅助区分是否仍有在途任务。
    if (exitActive && inFlight > 0) return EXIT_STATE.working;
    return EXIT_STATE.standby;
  }

  function metricCard(label, value, unit, sub, neutral, stale) {
    return `<div class="metric-card${neutral ? " neutral" : ""}${stale ? " stale" : ""}">
      <div class="metric-label">${esc(label)}</div>
      <div class="metric-value"><span>${esc(value)}</span>${unit ? `<span class="metric-unit">${esc(unit)}</span>` : ""}</div>
      <div class="metric-sub">${esc(sub || "")}</div>
    </div>`;
  }

  function renderDash() {
    const b = state.status;
    const core = b ? b.core : null;
    if (core) setPill($("#top-phase"), state.statusStale ? "状态更新中断" : (PHASE_LABEL[core.phase] || core.phase), state.statusStale ? "warn" : PHASE_CLASS[core.phase]);
    const toggle = $("#btn-service-toggle");
    if (toggle && core) {
      const running = core.phase === "ready" || core.phase === "degraded" || core.phase === "starting";
      toggle.textContent = running ? "停止服务" : "启动服务";
      toggle.className = "btn " + (running ? "" : "primary");
      toggle.dataset.action = running ? "stop" : "start";
      toggle.disabled = core.phase === "starting" || core.phase === "stopping";
    }
    renderGlobalBanner(core);
    renderOverview(b);
    renderDiagnostics(b);
  }

  function renderGlobalBanner(core) {
    const el = $("#global-banner");
    if (!el) return;
    if (!core) { el.innerHTML = ""; return; }
    if (core.phase === "failed") el.innerHTML = `<div class="banner err"><div><b>服务启动失败：</b>${esc(core.message || "未知原因")} <a href="#diagnostics" data-goto-diag="1">查看诊断</a></div></div>`;
    else if (core.phase === "degraded") el.innerHTML = `<div class="banner warn"><div><b>降级运行：</b>${esc(core.message || "")} <a href="#diagnostics" data-goto-diag="1">查看诊断</a></div></div>`;
    else if (core.phase === "stopped" && core.message) el.innerHTML = `<div class="banner info"><div>${esc(core.message)}</div></div>`;
    else el.innerHTML = "";
  }

function staleCaption(cachedAt) {
    const n = Number(cachedAt || 0);
    const t = n > 0 ? fmtLocalTime(n * 1000, false) : "";
    return t ? `状态已过期 · 缓存于 ${t}` : "状态已过期";
  }
  function staleSub(base, stale, cachedAt) {
    if (!stale) return base || "";
    return staleCaption(cachedAt) + (base && base !== "等待播放" ? " · " + base : "");
  }
  function renderFlow(g, active, stale) {
    const bar = $("#ov-flow-bar"), legend = $("#ov-flow-legend"), totalEl = $("#ov-flow-total");
    if (!bar || !legend) return;
    if (stale) {
      bar.innerHTML = "";
      legend.innerHTML = `<span class="small muted">状态已过期，等待核心恢复后更新</span>`;
      if (totalEl) totalEl.textContent = "";
      return;
    }
    const sess = g && g.sess;
    if (!active || !sess) {
      bar.innerHTML = "";
      legend.innerHTML = `<span class="small muted">等待播放</span>`;
      if (totalEl) totalEl.textContent = "";
      return;
    }
    const exits = sess.exits || {};
    const vals = [1, 2, 3, 4].map((slot) => {
      const tr = exits["P" + slot] || exits["p" + slot] || null;
      return Math.max(0, Number(tr && tr.delivered_bytes ? tr.delivered_bytes : 0));
    });
    const total = vals.reduce((a, b) => a + b, 0);
    if (!(total > 0)) {
      bar.innerHTML = "";
      legend.innerHTML = `<span class="small muted">等待播放</span>`;
      if (totalEl) totalEl.textContent = "";
      return;
    }
    const pct = vals.map((v) => v * 100 / total);
    bar.innerHTML = pct.map((p, i) => p > 0 ? `<div class="flow-seg p${i + 1}" style="width:${p.toFixed(2)}%" title="P${i + 1} ${p.toFixed(1)}%"></div>` : "").join("");
    const p12 = pct[0] + pct[1], p34 = pct[2] + pct[3];
    legend.innerHTML = pct.map((p, i) => `<span class="flow-item"><i class="flow-swatch p${i + 1}"></i>P${i + 1} <b>${p.toFixed(1)}%</b></span>`).join("")
      + `<span class="flow-combo">P1+P2 <b>${p12.toFixed(1)}%</b></span>`
      + `<span class="flow-combo">P3+P4 <b>${p34.toFixed(1)}%</b></span>`;
    if (totalEl) totalEl.textContent = `本次有效交付 ${fmtBytes(total)}`;
  }

  function renderOverview(b) {
    const core = b ? b.core : null;
    const g = gatherMedia(b);
    const app = appliedOrDraft();
    const cache = g.cache;
    const mode = (core && core.mode) || app.mode || "aggregate_cache";
    const connection = app.connection_mode || "clash";
    const isAgg = mode === "aggregate_cache" || mode === "aggregate";
    const showCache = mode === "aggregate_cache" || mode === "cache";
    const isOff = mode === "off";
    const runningBond = !!(core && core.bond_running);
    const phase = core ? core.phase : "stopped";
    const apiStale = !!state.statusStale;
    const bondStale = isAgg && (apiStale || !!(b && b.bond && b.bond.stale));
    const cacheStale = showCache && (apiStale || !!(b && b.cache && b.cache.stale));
    const anyStale = apiStale || bondStale || cacheStale;
    const bondCachedAt = b && b.bond ? b.bond.cached_at : null;
    const cacheCachedAt = b && b.cache ? b.cache.cached_at : null;
    const cacheActive = !!(cache && (cache.mainPlaybackActive || cache.playbackUsingCache));
    const bondActive = !!g.active;
    const active = isOff ? false : (mode === "cache" ? cacheActive : (mode === "aggregate" ? bondActive : (bondActive || cacheActive)));

    const hide = (sel, h) => { const el = $(sel); if (el) el.classList.toggle("hidden", !!h); };
    hide("#ov-service-addr", isOff);
    hide("#ov-metrics-head", isOff);
    hide("#ov-metrics", isOff);
    hide("#ov-cache-card", !showCache);
    hide("#ov-lines-card", !isAgg);
    hide("#ov-schedule-card", !isAgg);

    // ---- service card
    const dot = $("#ov-service-dot"), stTitle = $("#ov-service-state"), sub = $("#ov-service-sub");
    if (dot) dot.className = "status-dot " + (isOff ? "" : (apiStale ? "warn" : (PHASE_CLASS[phase] || "")));
    if (stTitle) stTitle.textContent = isOff ? "已停止" : (core ? (PHASE_LABEL[phase] || phase) + (apiStale ? " · 状态过期" : "") : "加载中");
    const clashState = b && b.clash ? b.clash.state : "";
    if (sub) {
      if (isOff) sub.textContent = "工作模式已关闭 · 请让播放器直接连接原 Emby 地址";
      else if (core) {
        const modeLabel = MODE_LABEL[mode] || mode || "—";
        let conn = "";
        if (isAgg) conn = connection === "manual" ? " · 手动 SOCKS5" : ` · Clash ${CLASH_LABEL[clashState] || "未配置"}`;
        sub.textContent = modeLabel + conn;
      }
    }
    const avail = !isOff && !!(b && b.local_url_available);
    const url = (b && b.local_url) || "http://127.0.0.1:18096";
    if ($("#local-url")) $("#local-url").textContent = url;
    setPill($("#local-url-pill"), avail ? "可用" : "未就绪", avail ? "ok" : "");
    const note = $("#local-url-note");
    if (note) {
      if (isOff) note.textContent = "";
      else if (avail) note.textContent = "在播放器或 Emby 客户端中填写此地址；电视、手机等其他设备不能使用此本机地址。";
      else if (phase === "starting") note.textContent = "核心启动中，健康检查通过后即可使用。";
      else note.textContent = "服务未运行或核心未就绪，本机播放地址暂不可用。";
    }
    const alert = $("#ov-service-alert");
    if (alert) {
      if (!isOff && core && (phase === "failed" || phase === "degraded")) {
        alert.innerHTML = `<div class="wnote ${phase === "failed" ? "err" : "warn"}">${esc(core.message || (phase === "failed" ? "核心启动失败" : "部分核心降级运行"))} <button class="btn link small" data-goto-tab="diagnostics">查看诊断详情</button></div>`;
      } else alert.innerHTML = "";
    }

    // ---- unified stale banner
    const staleBanner = $("#ov-stale-banner");
    if (staleBanner) {
      if (anyStale) {
        const cached = bondStale ? bondCachedAt : cacheCachedAt;
        staleBanner.classList.remove("hidden");
        staleBanner.innerHTML = `<div>状态更新暂时中断，正在重新连接核心。${cached ? `<span class="small" style="margin-left:8px;opacity:.8;">上次有效数据 ${esc(fmtLocalTime(Number(cached) * 1000, false))}</span>` : ""}</div>`;
      } else {
        staleBanner.classList.add("hidden");
        staleBanner.innerHTML = "";
      }
    }

    // ---- core media metrics
    const sess = g.sess, ad = g.ad;
    const liveTag = $("#ov-live-tag");
    if (liveTag) {
      if (anyStale) {
        liveTag.textContent = "状态已过期";
        liveTag.className = "live-tag stale";
      } else if (active) {
        let text = "正在播放";
        if (mode === "aggregate_cache") text = bondActive ? (sess && sess.actual_aggregate ? "正在播放 · 多线路聚合" : "正在播放") : "正在播放 · 缓存供给";
        else if (mode === "aggregate") text = sess && sess.actual_aggregate ? "正在播放 · 多线路聚合" : "正在播放";
        liveTag.textContent = text;
        liveTag.className = "live-tag live";
      } else {
        liveTag.textContent = "等待播放";
        liveTag.className = "live-tag";
      }
    }
    const metricsEl = $("#ov-metrics");
    if (metricsEl) {
      metricsEl.classList.remove("cols-2", "cols-3");
      if (mode === "cache") {
        metricsEl.classList.add("cols-2");
        const up = cache ? Number(cache.upstreamMbps || 0) : null;
        const down = cache ? Number(cache.downstreamMbps || 0) : null;
        metricsEl.innerHTML = [
          metricCard("上游速度", up != null ? up.toFixed(2) : "未知", up != null ? "Mbps" : "",
            staleSub(cacheActive ? "EBCache 从上游读取" : "等待播放", cacheStale, cacheCachedAt), !cache || !cacheActive, cacheStale),
          metricCard("播放器交付速度", down != null ? down.toFixed(2) : "未知", down != null ? "Mbps" : "",
            staleSub(cacheActive ? "EBCache 写给播放器" : "等待播放", cacheStale, cacheCachedAt), !cache || !cacheActive, cacheStale),
        ].join("");
      } else if (mode === "aggregate" || mode === "aggregate_cache") {
        if (mode === "aggregate") metricsEl.classList.add("cols-3");
        const delivered = sess ? Number(sess.delivered_recent_mbps != null ? sess.delivered_recent_mbps : sess.delivered_mbps) || 0 : 0;
        const bitrate = ad && ad.bitrate_mbps ? Number(ad.bitrate_mbps) : null;
        const target = ad && ad.target_mbps != null ? Number(ad.target_mbps) : null;
        const prot = g.protection;
        const bitrateSub = bitrate ? (ad.bitrate_confidence && ad.bitrate_confidence >= 0.7 ? "可信码率" : "估算码率") : (active ? "码率未知" : "等待播放");
        const deliveredSub = active ? (bondActive ? (sess && sess.actual_aggregate ? "多线路有序交付" : "单线路交付") : "缓存正在供给 · 等待聚合取流") : "等待播放";
        const targetSub = active && ad && ad.cache_multiplier ? `${Number(ad.cache_multiplier).toFixed(2)}× 消费速率` : (active ? "调度目标" : "等待播放");
        const protSub = active ? (g.sessionMatch ? "来自前向缓存水位" : "缓存会话未匹配") : "等待播放";
        const cards = [
          metricCard("媒体码率", bitrate ? bitrate.toFixed(2) : "未知", bitrate ? "Mbps" : "",
            staleSub(bitrateSub, bondStale, bondCachedAt), !bitrate, bondStale),
          metricCard("实际聚合交付速度", active ? delivered.toFixed(1) : "0.0", "Mbps",
            staleSub(deliveredSub, bondStale, bondCachedAt), !(active && bondActive), bondStale),
          metricCard("动态目标带宽", target != null && active ? target.toFixed(1) : "未知", target != null && active ? "Mbps" : "",
            staleSub(targetSub, bondStale, bondCachedAt), !(target != null && active), bondStale),
        ];
        if (mode === "aggregate_cache") {
          cards.push(metricCard("估计缓存保护时长", prot != null && active ? prot.toFixed(1) : "未知", prot != null && active ? "秒" : "",
            staleSub(protSub, bondStale || cacheStale, bondStale ? bondCachedAt : cacheCachedAt), !(prot != null && active), bondStale || cacheStale));
        }
        metricsEl.innerHTML = cards.join("");
      }
    }

    // ---- cache card
    const pill = $("#cache-pill");
    const forwardEl = $("#ov-cache-forward"), highEl = $("#ov-cache-high"), capEl = $("#ov-cache-capacity");
    const prog = $("#ov-cache-progress"), stateEl = $("#ov-cache-state-text"), multEl = $("#ov-cache-mult");
    const cacheCard = $("#ov-cache-card");
    if (cacheCard) cacheCard.classList.toggle("stale-data", cacheStale && showCache);
    if (!cache) {
      if (pill) { pill.className = "pill"; pill.textContent = mode === "cache" ? (core && core.cache_running ? "等待播放" : "未运行") : "等待播放"; }
      if (forwardEl) forwardEl.textContent = "—";
      if (highEl) highEl.textContent = "—";
      if (capEl) capEl.textContent = "—";
      if (prog) { prog.style.width = "0%"; prog.className = "progress-fill"; }
      if (stateEl) stateEl.textContent = "等待播放";
      if (multEl) multEl.textContent = "";
    } else {
      const cs = cache.cacheState || "";
      const csLabel = CACHE_STATE_LABEL[cs] || cs || "未知";
      if (pill) { pill.className = "pill " + (cacheStale ? "warn" : (CACHE_STATE_CLASS[cs] || "")); pill.textContent = csLabel + (cacheStale ? " · 状态过期" : ""); }
      const fwd = Number(cache.contiguousForwardBytes || 0);
      const high = Number(cache.forwardHighWatermarkBytes || 0) || Number(cache.cacheCapacityBytes || 0);
      const cap = Number(cache.cacheCapacityBytes || 0);
      const pct = high > 0 ? Math.max(0, Math.min(100, fwd * 100 / high)) : 0;
      if (forwardEl) forwardEl.textContent = fmtBytes(fwd);
      if (highEl) highEl.textContent = high ? fmtBytes(high) : "未知";
      if (capEl) capEl.textContent = cap ? fmtBytes(cap) : "未知";
      if (prog) { prog.style.width = pct.toFixed(1) + "%"; prog.className = "progress-fill " + (cacheStale ? "warn" : (pct >= 85 ? "ok" : pct < 20 ? "warn" : "")); }
      if (stateEl) {
        if (cacheStale) stateEl.textContent = `上次状态：${csLabel}`;
        else stateEl.textContent = (cacheActive && cache.cacheStateReason) ? "正在使用缓存预读" : csLabel;
      }
      if (multEl) multEl.textContent = ad && ad.cache_multiplier != null && active && !bondStale ? `动态倍率 ${Number(ad.cache_multiplier).toFixed(2)}×` : "";
    }

    // ---- lines table (always 4 rows) + flow distribution
    const tbody = $("#ov-lines-table tbody");
    if (tbody) {
      const bondExits = (g.bond && g.bond.exits) || [];
      const adExits = (ad && ad.exits) || [];
      const appExits = normalizeExits(app.exits);
      let working = 0;
      const rows = [];
      for (let slot = 1; slot <= 4; slot++) {
        const cfg = appExits.find((x) => x.slot === slot) || { slot, enabled: false };
        const bExit = bondExits.find((x, i) => {
          const nm = String(x.name || x.id || "");
          return nm === "P" + slot || nm === "p" + slot || i === slot - 1;
        });
        const adExit = adExits.find((x) => Number(x.priority) === slot || x.name === "P" + slot) || null;
        const configured = cfg.enabled || !!bExit || !!(adExit && adExit.state !== "disabled");
        const isClosed = appExits.every((x) => !x.enabled) && !bExit && !adExit;
        const st = bondStale ? EXIT_STATE.stale : exitDisplayState(adExit, bExit || { state: configured ? "standby" : "disabled" }, runningBond, configured && !isClosed);
        if (st.cls === "working") working++;
        const node = nodeNameForSlot(slot, app);
        const nodeText = !configured ? "未配置" : ((!cfg.enabled && st.cls !== "working") ? "—" : (node || "未选择节点"));
        const tr = (sess && sess.exits && sess.exits[bExit ? (bExit.name || bExit.id) : ("P" + slot)]) || null;
        const rate = active && !bondStale && adExit ? Number(adExit.effective_mbps || 0) : null;
        const vol = active && !bondStale ? Number((tr && tr.delivered_bytes) || (adExit && adExit.session_bytes) || 0) : null;
        rows.push(`<tr>
          <td>P${slot}</td>
          <td><span class="line-node${configured ? "" : " muted"}" title="${esc(nodeText)}">${esc(nodeText)}</span></td>
          <td><span class="state-chip ${st.cls}">${esc(st.label)}</span></td>
          <td class="num">${rate != null ? rate.toFixed(2) + " Mbps" : "<span class=muted>—</span>"}</td>
          <td class="num">${vol != null ? fmtBytes(vol) : "<span class=muted>—</span>"}</td>
        </tr>`);
      }
      tbody.innerHTML = rows.join("");
      const sum = $("#ov-lines-summary");
      if (sum) sum.textContent = bondStale ? "状态数据已过期" : (!runningBond ? "聚合核心未运行" : (active && bondActive ? `正在使用 ${working} 条线路` : "已配置线路待命"));
      renderFlow(g, active && bondActive, bondStale);
    }

    // ---- schedule explanation
    const lineEl = $("#ov-sched-line");
    const detailEl = $("#ov-sched-detail");
    let schedLine = "正在等待播放器请求数据";
    if (!core || phase === "stopped") schedLine = "服务已停止，启动后等待播放器请求数据";
    else if (phase === "starting") schedLine = "服务正在启动，请稍候";
    else if (bondStale) schedLine = "状态已过期，等待核心恢复后更新";
    else if (!g.bond) schedLine = "正在读取调度状态";
    else if (active && !bondActive) schedLine = "缓存正在向播放器供给，聚合核心暂未取流";
    else if (!active) schedLine = "正在等待播放器请求数据";
    else {
      const adExits = (ad && ad.exits) || [];
      const workingNames = adExits.filter((x) => x.state === "working" && x.active !== false && String(x.gate_state || "").toLowerCase() !== "draining").map((x) => "P" + Number(x.priority || 0)).filter((x) => x !== "P0");
      const workingText = workingNames.join("、");
      if (ad && ad.cache_full) schedLine = "缓存充足，正在降低带宽目标";
      else if (ad && ad.target_met) schedLine = workingText ? `${workingText} 已满足目标，其他线路待命` : "当前线路已满足目标";
      else if (g.protection != null && g.protection < 10) schedLine = "缓存不足，正在启用更多线路补充带宽";
      else if (ad && ad.target_status && /below|short|deficit|need|under|不足/i.test(ad.target_status)) schedLine = "带宽略低于目标，正在启用更多线路补充";
      else if (workingNames.length > 1) schedLine = `${workingText} 正在并行交付，播放稳定`;
      else if (workingNames.length === 1) schedLine = `${workingText} 正在交付，其他线路待命`;
      else schedLine = "播放稳定，保持当前调度";
    }
    if (lineEl) lineEl.textContent = schedLine;
    if (detailEl) {
      if (bondStale) {
        detailEl.innerHTML = `<div>当前显示的是上一次有效调度数据，状态恢复后会自动更新。</div>`;
      } else if (active && !bondActive) {
        detailEl.innerHTML = `<div>缓存核心正在向播放器交付数据，聚合核心当前没有活跃的媒体会话；实时指标以可确认的数据为准，无法确认时显示未知。</div>`;
      } else if (!active || !ad) {
        detailEl.innerHTML = `<div>当前没有进行中的有效播放会话。实时指标保持 0 或未知，最近一次播放的统计可在「播放记录」中查看。</div>`;
      } else {
        detailEl.innerHTML = [
          `<div><b>调度原因：</b>${esc(ad.target_reason || ad.reason || "—")}</div>`,
          `<div><b>目标：</b>${ad.target_mbps != null ? Number(ad.target_mbps).toFixed(2) + " Mbps" : "未知"} · 倍率 ${ad.cache_multiplier != null ? Number(ad.cache_multiplier).toFixed(2) + "×" : "—"} · 消费速率 ${ad.consumption_mbps != null ? Number(ad.consumption_mbps).toFixed(2) + " Mbps" : "未知"} · 播放倍速 ${ad.playback_rate ? Number(ad.playback_rate).toFixed(2) + "×" : "1.00×"}</div>`,
          `<div><b>缓存水位反馈：</b>${ad.cache_feedback_valid ? "有效" : "无效"}${ad.cache_feedback_note ? "（" + esc(ad.cache_feedback_note) + "）" : ""} · 媒体会话匹配：${g.sessionMatch ? "是" : "否/未知"}</div>`,
          `<div><b>调度状态：</b>${ad.target_met ? "已达标" : (ad.target_status || "调整中")} · 分配方式：${ad.allocation_mode === "balanced" ? "均衡分配" : "优先级补足"}</div>`,
        ].join("");
      }
    }

    // ---- sync diagnostics
    renderDiagnostics(b);
  }

    function renderCoreCard(core, b) {
    if (!core) return;
    const kv = [
      ["状态机阶段", `<span class="pill ${PHASE_CLASS[core.phase] || ""}">${esc(PHASE_LABEL[core.phase] || core.phase)}</span>`],
      ["生效模式", esc(MODE_LABEL[core.mode] || core.mode)],
      ["EmbyBond 进程", core.bond_running ? `<span class="pill ok">运行中 PID ${core.pid_bond}</span>` : `<span class="pill">未运行</span>`],
      ["EBCache 进程", core.cache_running ? `<span class="pill ok">运行中 PID ${core.pid_cache}</span>` : `<span class="pill">未运行</span>`],
      ["生效线路", (core.effective_exits && core.effective_exits.length) ? esc(core.effective_exits.join(" ｜ ")) : "—"],
      ["运行实例 / 配置版本", `#${core.instance_id} / v${core.config_version}`],
      ["启动时间", core.started_at ? fmtTime(core.started_at) : "—"],
      ["状态数据时间", b ? fmtTime(b.fetched_at) : "—"],
    ];
    if ($("#core-kv")) $("#core-kv").innerHTML = kv.map(([k, v]) => `<div class="item"><span class="k">${k}</span><span class="v">${v}</span></div>`).join("");
    const msg = $("#core-message");
    if (msg) msg.innerHTML = core.message ? `<div class="banner ${core.phase === "failed" ? "err" : core.phase === "degraded" ? "warn" : "info"}"><div>${esc(core.message)}</div></div>` : "";
    renderClashView(b ? b.clash : (state.clash || null), $("#clash-view"), false);
  }

  function renderAgg(b) {
    const pill = $("#agg-pill");
    const tbody = $("#agg-exits-table tbody");
    if (!tbody) return;
    const bond = b && b.bond && b.bond.status ? b.bond.status : null;
    const bondStale = b && b.bond && b.bond.stale;
    if (!bond) {
      if (pill) { pill.className = "pill"; pill.textContent = bondStale ? "状态暂不可读" : (b && b.core && !b.core.bond_running ? "EmbyBond 未运行" : "无数据"); }
      if ($("#agg-metrics")) $("#agg-metrics").innerHTML = "";
      tbody.innerHTML = `<tr><td colspan="10" class="muted">${b && b.core && !b.core.bond_running ? "当前模式不需要聚合核心，或核心尚未启动。" : (bondStale ? "状态读取失败，自动重试中…" : "等待核心状态…")}</td></tr>`;
      if ($("#agg-note")) $("#agg-note").textContent = bondStale && b.bond.error ? b.bond.error : "";
      return;
    }
    const picked = pickMainSession(bond);
    const sess = picked.sess;
    const sessHistorical = picked.historical;
    let ptext = "等待播放", pcls = "";
    if (sess) {
      if (sessHistorical) { ptext = "历史会话（当前无活跃播放）"; pcls = ""; }
      else if (sess.actual_aggregate) { ptext = "真正聚合中"; pcls = "ok"; }
      else if (sess.configured_aggregate) { ptext = "单路透传（未形成聚合）"; pcls = "warn"; }
      else { ptext = "未启用聚合"; pcls = "warn"; }
    }
    if (bondStale) { ptext = (ptext === "等待播放" ? "" : ptext + " · ") + "状态数据过期"; pcls = "warn"; }
    if (pill) { pill.className = "pill " + pcls; pill.textContent = ptext; }

    const ad = (sess && sess.adaptive) || null;
    const deliveredMbps = sess ? (sess.delivered_recent_mbps != null ? sess.delivered_recent_mbps : sess.delivered_mbps) : 0;
    const targetMbps = ad ? ad.target_mbps : null;
    const bitrateMbps = ad && ad.bitrate_mbps ? Number(ad.bitrate_mbps) : null;
    const bitrateConf = ad && ad.bitrate_confidence != null ? Number(ad.bitrate_confidence) : null;
    const fbValid = !!(ad && ad.cache_feedback_valid);
    const cacheProt = ad && ad.cache_protection_sec != null ? Number(ad.cache_protection_sec) : null;
    const cacheMult = ad && ad.cache_multiplier != null ? Number(ad.cache_multiplier) : null;
    const sessLabel = sessHistorical ? "最近有效媒体会话（历史数据）" : "当前媒体会话";
    const metrics = [
      { k: "聚合有序交付速率（近 5 秒）", v: sess ? fmtMbps(deliveredMbps) : "—", s: sess ? `${sessLabel} ${sess.id || "-"} · 累计有效交付 ${fmtBytes(sess.delivered_bytes)} · 双出口同时交付：${sess.dual_exit_delivered ? "是" : "否"} · 媒体会话ID ${sess.media_session_id || "未知"}` : "尚无有效媒体会话" },
      { k: "媒体码率及可信度", v: bitrateMbps ? bitrateMbps.toFixed(2) + " Mbps" : "未知", s: bitrateMbps ? `来源：${ad.bitrate_source || "unknown"} · 可信度：${bitrateConf != null ? Math.round(bitrateConf * 100) + "%" : "未知"}` : "未能确认可信码率" },
      { k: "动态目标带宽 / 倍率", v: targetMbps != null ? fmtMbps(targetMbps) : "—", s: targetMbps != null ? `来源：${ad.target_source || "?"} · 消费速率：${ad.consumption_mbps ? Number(ad.consumption_mbps).toFixed(2) + " Mbps" : "未知"} · 倍率：${cacheMult != null ? cacheMult.toFixed(2) + "×" : "—"} · 播放倍速：${ad.playback_rate ? Number(ad.playback_rate).toFixed(2) + "×" : "1.00×"} · 缓存保护：${cacheProt != null ? cacheProt.toFixed(1) + " s" : "未知"} · 水位反馈：${fbValid ? "有效" : "无效"}` : "等待会话建立" },
      { k: "调度目标原因", v: ad && ad.target_reason ? ad.target_reason : (ad && ad.reason ? ad.reason : (ad ? ad.target_status : "—")), s: ad ? `${ad.allocation_mode || ""} · 有效实测吞吐 ${fmtMbps(ad.effective_mbps)} · 缓冲 ${fmtBytes(ad.buffered_bytes || 0)} · 反馈有效率 ${ad.cache_feedback_samples ? Math.round(100 * (ad.cache_feedback_valid_samples || 0) / ad.cache_feedback_samples) + "%" : "未知"}${ad.target_met ? " · 已达标" : ad.target_status ? " · " + ad.target_status : ""}` : "—" },
    ];
    if ($("#agg-metrics")) $("#agg-metrics").innerHTML = metrics.map((m) => `<div class="metric"><div class="k">${esc(m.k)}</div><div class="v">${esc(m.v)}</div><div class="s">${esc(m.s)}</div></div>`).join("");

    const exitsCfg = (bond.exits || []);
    const rows = [];
    for (const ex of exitsCfg) {
      const name = ex.name || "";
      const tr = (sess && sess.exits && sess.exits[name]) || null;
      const adExit = (ad && ad.exits) ? ad.exits.find((x) => x && x.name === name) : null;
      const currentEff = adExit ? Number(adExit.effective_mbps || 0) : null;
      const sessEff = tr ? tr.delivered_bytes : 0;
      const sessUp = tr ? tr.upstream_bytes : 0;
      const ok = tr ? tr.chunks_ok : 0;
      const fail = tr ? tr.chunks_failed : 0;
      const durSec = Math.max(1, Number(sess && sess.duration_ms || 0) / 1000);
      const lineMbps = tr ? (Number(tr.delivered_bytes || 0) * 8 / durSec / 1e6) : 0;
      const stInfo = EXIT_STATE[(adExit && adExit.state) || ex.state] || { label: (adExit && adExit.state) || ex.state || "—", cls: "" };
      rows.push(`<tr>
        <td><b>${esc(name)}</b></td>
        <td>${esc(ex.id || "")}<div class="small muted mono">${esc(ex.socks || "")}</div></td>
        <td><span class="state-chip ${stInfo.cls}">${esc(stInfo.label)}</span></td>
        <td class="num">${currentEff != null ? currentEff.toFixed(2) : "—"}<div class="small muted">当前有效速率</div></td>
        <td class="num">${Number(ex.ewma_mbps || 0).toFixed(2)}<div class="small muted">历史容量 EWMA</div></td>
        <td class="num">${lineMbps.toFixed(2)}${sessHistorical ? '<div class="small muted">历史会话均速</div>' : '<div class="small muted">本会话有效均速</div>'}</td>
        <td class="num">${fmtBytes(sessEff)}</td>
        <td class="num">${fmtBytes(sessUp)}</td>
        <td class="num">${ok} / ${fail}</td>
        <td class="small">${esc(ex.last_error || "")}</td>
      </tr>`);
    }
    if (!rows.length) rows.push(`<tr><td colspan="10" class="muted">无出口配置数据</td></tr>`);
    tbody.innerHTML = rows.join("");

    const notes = [];
    if (sess) notes.push(`当前/最近会话：${sess.id || "-"}，模式 ${sess.mode || "?"}，状态 ${sess.status || "-"}，时长 ${((sess.duration_ms || 0) / 1000).toFixed(1)} s，分块 ${sess.chunks_ok || 0}/${sess.chunks_total || 0}，重试 ${sess.retries || 0}，重叠率 ${sess.overlap_ratio != null ? (sess.overlap_ratio * 100).toFixed(0) + "%" : "—"}`);
    if (bond.traffic && bond.traffic.exits) {
      const te = bond.traffic.exits.find((x) => x.name === (exitsCfg[0] && exitsCfg[0].id) || x.id === (exitsCfg[0] && exitsCfg[0].id)) || null;
      if (te) notes.push(`节点流量分类（${te.name || te.id}，累计）：有效交付 ${fmtBytes(te.effective_delivered_bytes)}，探测 ${fmtBytes(te.probe_bytes)}，校验 ${fmtBytes(te.validation_bytes)}，失败重试 ${fmtBytes(te.failed_retry_bytes)}，Hedge 未用 ${fmtBytes(te.hedge_unused_bytes)}`);
    }
    if ($("#agg-note")) $("#agg-note").textContent = notes.join(" ｜ ");
  }

  function renderCacheDetail(b) {
    const cache = b && b.cache && b.cache.status ? b.cache.status : null;
    const stale = b && b.cache && b.cache.stale;
    const metricsEl = $("#cache-metrics"), kvEl = $("#cache-kv"), tpEl = $("#throughput-metrics");
    if (!cache) {
      if (metricsEl) metricsEl.innerHTML = "";
      if (kvEl) kvEl.innerHTML = `<div class="small muted">${b && b.core && !b.core.cache_running ? "当前模式不需要缓存核心，或核心尚未启动。" : (stale ? "状态读取失败，自动重试中…" : "等待核心状态…")}</div>`;
      if (tpEl) tpEl.innerHTML = "";
      return;
    }
    const cs = cache.cacheState || "";
    const csLabel = CACHE_STATE_LABEL[cs] || cs || "未知";
    const highWm = Number(cache.forwardHighWatermarkBytes || 0);
    const lowWm = Number(cache.forwardLowWatermarkBytes || 0);
    const metrics = [
      { k: "缓存状态", v: csLabel, s: cache.cacheStateReason || "—" },
      { k: "前向预读缓冲", v: fmtBytes(cache.contiguousForwardBytes), s: `有效缓存 ${fmtBytes(cache.cacheUsedBytes)} / 容量 ${fmtBytes(cache.cacheCapacityBytes)}${highWm ? ` · 前向水位 ${fmtBytes(lowWm)}–${fmtBytes(highWm)}` : ""}` },
      { k: "播放是否命中缓存", v: cache.playbackUsingCache ? "是，正在使用缓存" : (cache.mainPlaybackActive ? "主播放活跃但未命中缓存" : "当前无主播放"), s: `重连次数 ${cache.reconnectCount || 0} · 滑窗回收 ${fmtBytes(cache.discardedBytes)} · 缓存耗尽等待 ${cache.starvationCount != null ? cache.starvationCount : "未知"}` },
    ];
    if (metricsEl) metricsEl.innerHTML = metrics.map((m) => `<div class="metric"><div class="k">${esc(m.k)}</div><div class="v">${esc(m.v)}</div><div class="s">${esc(m.s)}</div></div>`).join("");

    const g = gatherMedia(b);
    const ad = g.ad;
    const kv = [
      ["临时文件逻辑大小", fmtBytes(cache.tempFileLogicalBytes)],
      ["内存热缓存（RAM）", fmtBytes(cache.hotCacheBytes)],
      ["临时目录占用（含未删残留）", `${fmtBytes(cache.tempDirUsedBytes)} / 预算 ${cache.tempBudgetBytes ? fmtBytes(cache.tempBudgetBytes) : "—"}`],
      ["上游连接", cache.upstreamConnected ? '<span class="pill ok">已连接</span>' : '<span class="pill">未连接</span>'],
      ["上游是否重连中", cache.upstreamReconnecting ? '<span class="pill warn">是</span>' : "否"],
      ["缓存会话 / 聚合会话媒体匹配", `${g.sessionMatch ? "匹配" : "不匹配或未知"}<div class="small muted mono">EBCache ${esc(g.msidCache || "—")} · EmbyBond ${esc(g.msidBond || "—")}</div>`],
      ["媒体实体码率 / 缓存保护时长", `${ad && ad.bitrate_mbps ? Number(ad.bitrate_mbps).toFixed(2) + " Mbps" : "未知"} / ${g.protection != null ? g.protection.toFixed(1) + " s" : "未知"}`],
      ["缓存水位反馈有效率", `${ad && ad.cache_feedback_samples ? Math.round(100 * (ad.cache_feedback_valid_samples || 0) / ad.cache_feedback_samples) + "%" : "未知"}${ad && ad.cache_multiplier_changes != null ? ` · 倍率变化 ${ad.cache_multiplier_changes} 次` : ""}`],
      ["累计命中 / 滑窗回收", `${fmtBytes(cache.cacheHitBytes)} / ${fmtBytes(cache.discardedBytes)}`],
      ["异常标记", `${cache.authAbnormal ? '<span class="pill err">认证异常</span>' : ""} ${cache.mediaAddressInvalid ? '<span class="pill err">媒体地址可能失效</span>' : ""}`.trim() || "正常"],
      ["最近错误", cache.lastError || "无"],
    ];
    if (kvEl) kvEl.innerHTML = kv.map(([k, v]) => `<div class="item"><span class="k">${k}</span><span class="v small">${v}</span></div>`).join("");

    const sess = g.picked.sess;
    const aggDelivered = sess ? Number(sess.delivered_recent_mbps != null ? sess.delivered_recent_mbps : sess.delivered_mbps) : null;
    const tp = [
      { k: "① 上游取流（EBCache ← 上游）", v: fmtMbps(cache.upstreamMbps), s: "EBCache 从上游读取的速率" },
      { k: "② 聚合有序交付（EmbyBond → EBCache）", v: aggDelivered != null ? fmtMbps(aggDelivered) : "—", s: `实际有序交付速度${g.picked.historical ? "（最近历史会话）" : ""}` },
      { k: "③ 缓存到播放器交付（EBCache → 播放器）", v: fmtMbps(cache.downstreamMbps), s: "EBCache 写给播放器的速率" },
    ];
    if (tpEl) tpEl.innerHTML = tp.map((m) => `<div class="metric"><div class="k">${esc(m.k)}</div><div class="v">${esc(m.v)}</div><div class="s">${esc(m.s)}</div></div>`).join("");
  }

  function collectLogs(b) {
    const logs = [];
    const bond = b && b.bond && b.bond.ok ? b.bond.status : null;
    const cache = b && b.cache && b.cache.ok ? b.cache.status : null;
    if (bond) {
      const evs = (bond.recent_events || []).slice().reverse();
      for (const e of evs) {
        const parts = [];
        if (e.kind) parts.push(`[${e.kind}]`);
        if (e.method) parts.push(e.method);
        if (e.status) parts.push("HTTP " + e.status);
        if (e.category) parts.push("category=" + e.category);
        if (e.redirect_host) parts.push("redirect_host=" + e.redirect_host);
        if (e.redirect_mode) parts.push("redirect_mode=" + e.redirect_mode);
        if (e.exit) parts.push("exit=" + e.exit);
        if (e.range) parts.push("range=" + e.range);
        if (e.bytes) parts.push(fmtBytes(e.bytes));
        if (e.ms) parts.push(e.ms + "ms");
        if (e.msg) parts.push(e.msg);
        if (e.error) parts.push("ERROR: " + e.error);
        const err = !!(e.error || e.status >= 500 || /deny|reject|block|guard|miss|not allowed|fail|error/i.test((e.msg || "") + " " + (e.error || "")));
        const warn = !err && (e.status >= 400 || /warn|timeout|retry|cooldown/i.test((e.msg || "") + " " + (e.error || "")));
        logs.push({ time: e.time || "", core: "embybond", level: err ? "error" : warn ? "warn" : "info", msg: parts.join(" ") });
      }
    }
    if (cache) {
      if (cache.lastError) logs.push({ time: "", core: "ebcache", level: "error", msg: "最近错误：" + cache.lastError });
      if (cache.cacheStateReason) logs.push({ time: "", core: "ebcache", level: "info", msg: "缓存状态：" + cache.cacheStateReason });
      if (cache.cacheState === "not_using_cache" && !cache.cacheStateReason) logs.push({ time: "", core: "ebcache", level: "info", msg: "当前请求未被缓存（可能为小文件、不可缓存响应或已安全透传）" });
      if (cache.upstreamReconnecting) logs.push({ time: "", core: "ebcache", level: "warn", msg: "上游重连中" });
      if (cache.authAbnormal) logs.push({ time: "", core: "ebcache", level: "error", msg: "认证异常：请检查上游凭据或登录状态" });
      if (cache.mediaAddressInvalid) logs.push({ time: "", core: "ebcache", level: "warn", msg: "媒体地址可能失效" });
    }
    const core = b && b.core;
    if (core && core.message) logs.push({ time: "", core: "desktop", level: core.phase === "failed" ? "error" : core.phase === "degraded" ? "warn" : "info", msg: core.message });
    return logs;
  }

  function renderLogs() {
    const box = $("#log-list");
    if (!box) return;
    const cf = ($("#log-core-filter") && $("#log-core-filter").value) || "all";
    const lf = ($("#log-level-filter") && $("#log-level-filter").value) || "all";
    const LEVEL_TXT = { error: "错误", warn: "警告", info: "信息" };
    const CORE_TXT = { embybond: "EmbyBond", ebcache: "EBCache", desktop: "桌面端" };
    const rows = (state.logs || []).filter((l) => (cf === "all" || l.core === cf) && (lf === "all" || l.level === lf));
    if (!rows.length) { box.textContent = (state.logs || []).length ? "当前筛选条件下没有日志" : "暂无事件"; return; }
    box.innerHTML = rows.slice(0, 160).map((l) => `<div class="line">
      ${l.time ? `<span class="t">${esc(fmtLocalTime(l.time, false))}</span>` : ""}
      <span class="src">${esc(CORE_TXT[l.core] || l.core)}</span>
      <span class="lvl ${l.level === "error" ? "e" : l.level === "warn" ? "w" : ""}">${LEVEL_TXT[l.level] || l.level}</span>
      <span class="msg ${l.level === "error" ? "e" : l.level === "warn" ? "w" : ""}">${esc(l.msg)}</span>
    </div>`).join("");
  }

  function renderEvents(b) {
    const bond = b && b.bond && b.bond.ok ? b.bond.status : null;
    const warnBox = $("#media-host-warn");
    if (warnBox) {
      const hosts = [];
      for (const e of ((bond && bond.recent_events) || [])) {
        if (e && e.category === "media" && e.redirect_mode === "pass-through" && e.redirect_host) {
          const h = String(e.redirect_host).trim().toLowerCase();
          if (h && !mediaHostCovers(h, state.draft && state.draft.media_hosts) && hosts.indexOf(h) < 0) hosts.push(h);
        }
      }
      if (hosts.length) {
        warnBox.className = "wnote warn";
        warnBox.innerHTML = `<div class="wt">媒体流量没有进入聚合</div><div>播放时 Emby 返回 302 跳转到 <span class="mono">${hosts.map(esc).join("、")}</span>，但该主机不在当前媒体主机白名单中，程序只能原样返回 302，播放器会直接访问它而绕过聚合与缓存。</div><div class="row mt8"><button class="btn sm primary" data-add-media-host="${esc(hosts[0])}">把 ${esc(hosts[0])} 加入白名单并应用…</button></div>`;
      } else {
        warnBox.className = "wnote warn hidden";
        warnBox.innerHTML = "";
      }
    }
    state.logs = collectLogs(b);
    renderLogs();
    if (bond && $("#bond-media-diag")) {
      const md = bond.media_diagnostics || {};
      const pairs = [
        ["PlaybackInfo 见 / 成功 / 解析", `${md.playback_info_seen || 0} / ${md.playback_info_ok || 0} / ${md.playback_info_parsed || 0}`],
        ["ItemInfo 见 / 成功 / 解析", `${md.item_info_seen || 0} / ${md.item_info_ok || 0} / ${md.item_info_parsed || 0}`],
        ["时长查询 见 / 成功 / 找到", `${md.duration_lookup_seen || 0} / ${md.duration_lookup_ok || 0} / ${md.duration_lookup_found || 0}`],
        ["容器时长 见 / 找到", `${md.duration_container_seen || 0} / ${md.duration_container_found || 0}`],
        ["已存播放配置 / 播放状态", `${md.stored_profiles || 0} / ${md.stored_playback_states || 0}`],
      ];
      $("#bond-media-diag").innerHTML = pairs.map(([k, v]) => `<div class="item"><span class="k">${k}</span><span class="v small">${esc(v)}</span></div>`).join("");
    }
  }

  function renderBuildInfo(b) {
    const el = $("#build-info");
    if (!el) return;
    const bi = b && b.build_info;
    if (!bi || typeof bi !== "object") {
      el.innerHTML = `<div class="item"><span class="k">构建信息</span><span class="v small muted">未知（未找到 build-info.json）</span></div>`;
      return;
    }
    const cores = bi.cores || {};
    const eb = cores.embybond || {};
    const ec = cores.ebcache || {};
    const proto = bi.protocol || {};
    const tool = bi.toolchain || {};
    const buildType = bi.buildType === "official"
      ? "正式构建（cores.lock 锁定提交）"
      : bi.buildType === "development"
        ? "开发构建（显式指定本地核心源码，非正式构建）"
        : "未知";
    const protoStatus = proto.status === "pending-upstream"
      ? "上游规范待合入"
      : proto.status === "merged-upstream"
        ? "权威文档已合入"
        : (proto.status || "未知");
    const patches = Array.isArray(bi.patches) ? bi.patches : [];
    const patchHtml = patches.length
      ? patches.map((p) => `<div class="mono small break">${esc(p.path || "未知")} · sha256 ${esc(String(p.sha256 || "").slice(0, 12))}… · ${p.applied ? "已应用" : "未应用"}</div>`).join("")
      : `<span class="small muted">无</span>`;
    const row = (k, v) => `<div class="item"><span class="k">${esc(k)}</span><span class="v small break">${v}</span></div>`;
    const coreRow = (label, c) => {
      if (!c || !c.commit) return row(label, "未知");
      const dirty = c.dirty ? " · 源码含未提交修改" : "";
      const lockHint = c.lockMatch === false ? " · 与锁定版本不一致" : "";
      const bin = c.binary || {};
      return row(label,
        `${esc(c.version || "未知")} · commit <span class="mono">${esc(String(c.commit).slice(0, 12))}…</span>（${esc(c.source || "unknown")}${esc(dirty)}${esc(lockHint)}）` +
        `<div class="small muted mono break">sha256 ${esc(bin.sha256 || "未记录")}</div>`);
    };
    let html = "";
    html += row("构建类型", esc(buildType));
    html += row("构建时间", esc(bi.builtAt || "未知"));
    if (bi.error) html += row("构建清单错误", `<span class="small hist-end-warn">${esc(bi.error)}</span>`);
    html += row("Desktop 版本", `v${esc((bi.desktop && bi.desktop.version) || (b && b.app_version) || "未知")}`);
    html += coreRow("EmbyBond 核心", eb);
    html += coreRow("EBCache 核心", ec);
    html += row("协同协议", `${esc(proto.name || "cache-feedback")} v${esc(proto.version || "1")} · 支持范围 ${esc(proto.supportedRange || "未知")} · <b>${esc(protoStatus)}</b>` +
      `<div class="small muted">权威规范：${esc((proto.authorityRepo || "").replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, ""))}/${esc(proto.authorityPath || "docs/cache-feedback-v1.md")}${proto.formalDocPresent ? "（源码中已存在）" : "（源码中尚未存在）"}</div>`);
    html += row("核心补丁", patchHtml);
    html += row("工具链", `Go ${esc(tool.go || "未知")}<br>Rust ${esc(tool.rustc || "未知")} · Cargo ${esc(tool.cargo || "未知")} · Node ${esc(tool.node || "未知")} · Tauri CLI ${esc(tool.tauriCli || "未知")} · ${esc(tool.hostTriple || "未知")}`);
    el.innerHTML = html;
  }

  function renderDiagnostics(b) {
    const core = b ? b.core : null;
    renderCoreCard(core, b);
    renderAgg(b);
    renderCacheDetail(b);
    renderEvents(b);
    renderBuildInfo(b);
  }

    // 与核心 IsMediaHost 保持一致：白名单主域名同时覆盖其子域名。
  function mediaHostCovers(host, list) {
    const h = String(host || "").trim().toLowerCase().replace(/\.$/, "");
    if (!h) return false;
    return (list || []).some((raw) => {
      const p = String(raw || "").trim().toLowerCase().replace(/\.$/, "");
      return !!p && (h === p || h.endsWith("." + p));
    });
  }

  function histMetric(v, digits, suffix) {
    if (v == null || v === "" || Number.isNaN(Number(v))) return "未知";
    return Number(v).toFixed(digits == null ? 1 : digits) + (suffix || "");
  }
  function histOpt(v) { return v == null || v === "" ? "未知" : String(v); }
  function historyEndReason(rec) {
    const raw = String((rec && rec.end_reason) || "").trim();
    if (!raw) return { label: "正常结束", cls: "hist-end-ok", raw: "" };
    if (/^(ok|normal|completed|done|eof)$/i.test(raw)) return { label: "正常结束", cls: "hist-end-ok", raw };
    if (/cancel|context canceled|client.*(close|disconnect|abort|cancel|stop)|player.*(close|stop|cancel)|播放器.*(取消|关闭|停止)|主动取消|主动断开/i.test(raw)) {
      return { label: "播放器主动结束（非故障）", cls: "hist-end-neutral", raw };
    }
    if (/error|timeout|fail|reset|refused|unavailable|broken/i.test(raw)) return { label: raw, cls: "hist-end-warn", raw };
    return { label: raw, cls: "", raw };
  }
  function historyRecordKey(rec, idx) {
    return String((rec && (rec.media_key || rec.id || rec.started_at)) || "") + "|" + String(idx);
  }
  function historyP34Ratio(rec) {
    const exits = Array.isArray(rec && rec.exit_delivered) ? rec.exit_delivered : [];
    if (!exits.length) return null;
    const p34 = exits.filter((x) => Number(x.priority) >= 3);
    const total = exits.reduce((s, x) => s + Number(x.delivered_bytes || 0), 0);
    if (total > 0) return p34.reduce((s, x) => s + Number(x.delivered_bytes || 0), 0) / total;
    if (p34.some((x) => x.ratio != null && isFinite(Number(x.ratio)))) {
      return p34.reduce((s, x) => s + Number(x.ratio || 0), 0);
    }
    return 0;
  }
  function historySummaryText(rec) {
    if (!rec) return "无播放记录";
    const exits = Array.isArray(rec.exit_delivered) ? rec.exit_delivered : [];
    const exitText = exits.length
      ? exits.map((x) => `P${x.priority} ${fmtBytes(x.delivered_bytes)} (${x.ratio != null ? (Number(x.ratio) * 100).toFixed(1) + "%" : "占比未知"})`).join(" ｜ ")
      : "未知";
    const ids = Array.isArray(rec.session_ids) ? rec.session_ids.join(", ") : "";
    const end = historyEndReason(rec);
    return [
      `播放时间：${fmtLocalTime(rec.started_at)} ~ ${fmtLocalTime(rec.ended_at)}`,
      `会话标识：${ids || rec.id || "未知"}（合并请求 ${rec.session_count || 1} 次）${rec.media_session_id ? " · 媒体会话ID " + rec.media_session_id : ""}${rec.item_id ? " · 影片项 " + rec.item_id : ""}`,
      `有效传输时长：${((Number(rec.transfer_duration_ms || 0)) / 1000).toFixed(1)} s`,
      `媒体码率：${rec.media_bitrate_mbps != null ? Number(rec.media_bitrate_mbps).toFixed(2) + " Mbps" : "未知"} · 来源：${rec.bitrate_source || "未知"} · 可信度：${rec.bitrate_confidence != null ? Math.round(Number(rec.bitrate_confidence) * 100) + "%" : "未知"}`,
      `首字节耗时：${histMetric(rec.ttfb_ms, 0, " ms")}`,
      `缓存保护时长：平均 ${histMetric(rec.cache_protection_avg_sec, 1, " s")} · 最低 ${histMetric(rec.cache_protection_min_sec, 1, " s")}`,
      `缓存水位反馈有效比例：${rec.cache_feedback_valid_ratio != null ? (Number(rec.cache_feedback_valid_ratio) * 100).toFixed(1) + "%" : "未知"}${rec.cache_feedback_samples ? `（${rec.cache_feedback_valid_samples || 0}/${rec.cache_feedback_samples}）` : ""}`,
      `动态带宽倍率变化次数：${histOpt(rec.cache_multiplier_changes)}`,
      `P1～P4 有效交付：${exitText}`,
      `上游实际取流：${fmtBytes(rec.upstream_bytes)} · 额外取流：${fmtBytes(rec.extra_upstream_bytes)}`,
      `缓存耗尽等待：${histOpt(rec.cache_starvation_waits)} · 上游重连：${histOpt(rec.cache_reconnects)} · 关键分块救援：${rec.chunk_rescue_count || 0} · 重试：${rec.chunk_retries || 0}`,
      `结束原因：${end.label}${end.raw && end.raw !== end.label ? "（原始：" + end.raw + "）" : ""}`,
    ].join("\n");
  }
  function historyDetailHtml(rec) {
    const exits = Array.isArray(rec.exit_delivered) ? rec.exit_delivered : [];
    const exitText = exits.length
      ? exits.map((x) => `P${x.priority} ${fmtBytes(x.delivered_bytes)}${x.ratio != null ? "（" + (Number(x.ratio) * 100).toFixed(1) + "%）" : ""}`).join(" · ")
      : "未知";
    const end = historyEndReason(rec);
    const kv = (k, v) => `<div class="kvrow"><span class="k">${esc(k)}</span><span class="v">${v}</span></div>`;
    return `<div class="hist-expand">
      ${kv("传输时长", `${((Number(rec.transfer_duration_ms || 0)) / 1000).toFixed(1)} s`)}
      ${kv("媒体码率", `${rec.media_bitrate_mbps != null ? Number(rec.media_bitrate_mbps).toFixed(2) + " Mbps" : "未知"}${rec.bitrate_confidence != null ? " · 可信度 " + Math.round(Number(rec.bitrate_confidence) * 100) + "%" : ""}`)}
      ${kv("首字节耗时", esc(histMetric(rec.ttfb_ms, 0, " ms")))}
      ${kv("平均 / 最低缓存保护", `${histMetric(rec.cache_protection_avg_sec, 1, " s")} / ${histMetric(rec.cache_protection_min_sec, 1, " s")}`)}
      ${kv("动态倍率变化", esc(histOpt(rec.cache_multiplier_changes) + " 次"))}
      ${kv("缓存水位反馈有效比例", rec.cache_feedback_valid_ratio != null ? (Number(rec.cache_feedback_valid_ratio) * 100).toFixed(1) + "%" + (rec.cache_feedback_samples ? `（${rec.cache_feedback_valid_samples || 0}/${rec.cache_feedback_samples}）` : "") : "未知")}
      ${kv("缓存耗尽等待", esc(histOpt(rec.cache_starvation_waits)))}
      ${kv("上游重连", esc(histOpt(rec.cache_reconnects)))}
      ${kv("关键分块救援 / 重试", `${rec.chunk_rescue_count || 0} / ${rec.chunk_retries || 0}`)}
      ${kv("各线路有效交付", esc(exitText))}
      ${kv("上游实际取流 / 额外取流", `${fmtBytes(rec.upstream_bytes)} / ${fmtBytes(rec.extra_upstream_bytes)}`)}
      ${kv("结束原因", `<span class="${end.cls}">${esc(end.label)}</span>${end.raw && end.raw !== end.label ? `<span class="small muted">（原始：${esc(end.raw)}）</span>` : ""}`)}
    </div>
    <div class="hist-detail-actions">
      <button class="btn sm" data-history-copy-detail="1">复制诊断摘要</button>
      <span class="small muted">会话 ${esc(rec.media_session_id || "未知")} · 合并请求 ${esc(rec.session_count || 1)} 次</span>
    </div>`;
  }
  function renderHistory() {
    const pill = $("#history-pill");
    const body = $("#history-body");
    const meta = $("#history-meta");
    if (!pill || !body) return;
    const h = state.history;
    if (h.error) {
      pill.className = "pill warn";
      pill.textContent = "读取异常";
      if (meta) meta.textContent = h.error;
      return;
    }
    if (!h.data) {
      pill.className = "pill";
      pill.textContent = "未加载";
      return;
    }
    const records = h.data.records || [];
    pill.className = "pill " + (records.length ? "ok" : "");
    pill.textContent = records.length ? `最近 ${records.length} 次` : "暂无记录";
    if (meta) meta.textContent = `最多 ${h.data.max_records || 20} 条 · 文件 ${fmtBytes(h.data.file_bytes || 0)} / 2 MiB${h.data.updated_at ? " · 更新 " + fmtLocalTime(h.data.updated_at) : ""}`;
    if (!records.length) {
      body.innerHTML = `<tr><td colspan="5" class="muted">暂无有效播放记录（完成一次有效播放后生成）</td></tr>`;
      return;
    }
    if (state.history.expanded == null && records[0]) state.history.expanded = historyRecordKey(records[0], 0);
    const rows = [];
    records.forEach((rec, idx) => {
      const key = historyRecordKey(rec, idx);
      const p34 = historyP34Ratio(rec);
      const expanded = state.history.expanded === key;
      rows.push(`<tr class="hist-row" data-history-row="${idx}" aria-expanded="${expanded ? "true" : "false"}">
        <td class="hist-time">${esc(fmtLocalTime(rec.started_at))}</td>
        <td class="num">${rec.media_bitrate_mbps != null ? Number(rec.media_bitrate_mbps).toFixed(2) + " Mbps" : '<span class="muted">未知</span>'}</td>
        <td class="num">${esc(histMetric(rec.ttfb_ms, 0, " ms"))}</td>
        <td class="num">${esc(histMetric(rec.cache_protection_avg_sec, 1, " s"))}</td>
        <td class="num">${p34 != null ? (p34 * 100).toFixed(1) + "%" : '<span class="muted">未知</span>'}</td>
      </tr>`);
      if (expanded) rows.push(`<tr class="hist-detail" data-history-detail="${idx}"><td colspan="5">${historyDetailHtml(rec)}</td></tr>`);
    });
    body.innerHTML = rows.join("");
  }
  async function loadPlaybackHistory(force) {
    if (!T || !T.core) return;
    const h = state.history;
    if (h.loading) return;
    if (!force && Date.now() - h.lastLoad < 4000) return;
    h.loading = true;
    try {
      const data = await invoke("get_playback_history");
      h.data = data;
      h.error = data && data.error ? data.error : null;
      h.lastLoad = Date.now();
    } catch (e) {
      h.error = String(e && e.message ? e.message : e);
    } finally {
      h.loading = false;
      renderHistory();
    }
  }

  // ------------------------------------------------------------------ bootstrap & polling
  async function loadBootstrap() {
    const boot = await invoke("get_bootstrap");
    state.bootstrap = boot;
    state.store = boot.store;
    state.clash = boot.clash;
    state.draft = cloneSettings(boot.store.draft || boot.store.applied || {});
    state.localErrors = boot.errors || [];
    $("#app-version").textContent = "v" + boot.app_version;
    renderConfig();
    renderSecretState();
    initWizard();
    const applied = boot.store.applied;
    const want = String(location.hash || "").replace("#", "");
    if (!applied) switchTab("guide");
    else if (["overview", "settings", "history", "diagnostics"].includes(want)) switchTab(want);
    else switchTab("overview");
    const st = await invoke("get_status");
    state.status = st;
    state.statusStale = false;
    renderDash();
    loadPlaybackHistory(true);
    renderConfigChrome();
    renderApplyBar();
  }

  // clash 视图的“实质变化”签名（忽略 checked_at，只用于决定是否需要重绘表单）。
  // 后台监控每 4.2 秒刷新一次核对时间，如果不忽略它，节点下拉框/输入框会被
  // 每秒轮询反复重建，表现为下拉被关掉或输入焦点丢失。
  function clashSig(v) {
    if (!v) return "";
    return JSON.stringify([
      v.state, v.message, v.version, v.controller_url, !!v.paused, v.warnings || [],
      (v.groups || []).map((g) => [
        g.slot, g.group, g.exists, g.type_ok, g.now || "", g.member_count,
        g.configured || "", g.binding_ok, g.node_available, g.entry_port, g.entry_ok,
        g.exit_verified, g.exit_evidence || "", g.candidates || [],
      ]),
    ]);
  }

  function isEditingForm() {
    const ae = document.activeElement;
    if (!ae || !ae.closest) return false;
    if (!ae.closest("#pane-settings, #pane-guide")) return false;
    const tag = ae.tagName;
    return tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA";
  }
  let clashRenderPending = false;

  // Clash 视图出现实质变化后，统一刷新高级设置与引导页里依赖它的区域
  function renderClashDependent() {
    renderClashView(state.clash, $("#clash-config-status"), false);
    renderConfigChrome();
    if (isGuideActive() && state.wizard) {
      renderWizard();
    } else {
      renderExits();
      renderApplyBar();
    }
  }

  async function pollOnce() {
    if (state.pollBusy) return;
    state.pollBusy = true;
    try {
      state.lastPoll = Date.now();
      const st = await invoke("get_status");
      state.status = st;
      state.statusStale = false;
      renderDash();
      if (Date.now() - state.history.lastLoad >= 4500) loadPlaybackHistory(false);
      if (state.draft) {
        // refresh clash view in config tab (low-frequency state from backend)
        const changed = clashSig(st.clash) !== clashSig(state.clash);
        state.clash = st.clash;
        if (changed) {
          if (state.wizard && !state.wizard.testing) wizardApplyProbeView(st.clash);
          if (isEditingForm()) {
            // 正在操作下拉框/输入框：推迟到失焦后再重绘，避免打断选择或输入
            clashRenderPending = true;
          } else {
            clashRenderPending = false;
            renderClashDependent();
          }
        } else if (state.clash && state.clash.checked_at) {
          // 仅“核对时间”变化：只更新这一行文字，不重建下拉框和输入框
          const timeEl = document.querySelector("#clash-config-status .clash-checked-at");
          const ts = String(state.clash.checked_at);
          if (timeEl && timeEl.dataset.clashChecked !== ts) {
            timeEl.dataset.clashChecked = ts;
            timeEl.textContent = "核对时间：" + fmtTime(state.clash.checked_at);
          }
        }
      }
      if (st.core && state.bootstrap && state.bootstrap.core && st.core.instance_id !== state.bootstrap.core.instance_id) {
        // instance changed: refresh bootstrap-lite info (secret presence, sidecars)
        state.bootstrap.core = st.core;
      }
    } catch (e) {
      /* 保留上一次有效状态，但标记为过期，避免把缓存数据当作实时状态 */
      if (state.status && !state.statusStale) {
        state.statusStale = true;
        renderDash();
      }
    } finally {
      state.pollBusy = false;
    }
  }

  function startPolling() {
    setInterval(() => {
      const hidden = document.visibilityState === "hidden";
      const interval = hidden ? 5000 : 1000;
      if (Date.now() - state.lastPoll >= interval - 50) pollOnce();
    }, 500);
  }

// ================================================================== 配置引导（3 步）
  function wnoteText(s) {
    return esc(s).replace(/\n/g, "<br />");
  }
  function isValidHostName(host) {
    const h = String(host || "").trim().toLowerCase();
    if (!h || h.length > 253) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h.split(".").every((p) => Number(p) >= 0 && Number(p) <= 255);
    if (!/^[a-z0-9.-]+$/.test(h)) return false;
    if (h.startsWith(".") || h.endsWith(".") || h.includes("..")) return false;
    return h.split(".").every((l) => l && !l.startsWith("-") && !l.endsWith("-") && l.length <= 63);
  }
  function isValidMediaHost(host) {
    const h = String(host || "").trim().toLowerCase();
    if (!isValidHostName(h)) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
    return h.includes(".");
  }
  function normalizeMediaHost(raw) {
    let s = String(raw == null ? "" : raw).trim().toLowerCase();
    if (!s) return "";
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    if (s.includes("@")) s = s.split("@").pop();
    s = s.split(/[\/?#]/)[0];
    s = s.replace(/:(\d+)$/, "");
    s = s.replace(/\.$/, "");
    return s;
  }
  function parseServerInput(raw, fallbackScheme) {
    let s = String(raw == null ? "" : raw).trim();
    if (!s) return { ok: false, error: "请填写服务器地址" };
    let scheme = String(fallbackScheme || "https").toLowerCase();
    let explicitScheme = false;
    const sm = s.match(/^([a-z][a-z0-9+.-]*):\/\//i);
    if (sm) { scheme = sm[1].toLowerCase(); explicitScheme = true; s = s.slice(sm[0].length); }
    if (scheme !== "http" && scheme !== "https") return { ok: false, error: "服务器地址只支持 https://（聚合模式必须使用 HTTPS）" };
    s = s.split(/[?#]/)[0];
    const slash = s.indexOf("/");
    const authority = slash >= 0 ? s.slice(0, slash) : s;
    const path = slash >= 0 ? s.slice(slash).replace(/\/+$/, "") : "";
    if (authority.includes("@")) return { ok: false, error: "服务器地址里不要包含用户名或 @ 部分" };
    const cm = authority.match(/^([^:]+)(?::(\d+))?$/);
    if (!cm) return { ok: false, error: "服务器地址格式不正确，示例：https://wfc.example.com:443" };
    const host = cm[1].trim().toLowerCase().replace(/\.$/, "");
    const rawPort = cm[2] || "";
    if (!isValidHostName(host)) return { ok: false, error: "服务器地址格式不正确（只需域名或 IP，例如 wfc.example.com）" };
    let port, rawPortPort = null;
    if (rawPort) {
      port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: "端口应为 1–65535 的数字" };
      rawPortPort = port;
    } else port = scheme === "https" ? 443 : 80;
    return { ok: true, scheme, explicitScheme, host, port, rawPortPort, path, url: `${scheme}://${host}:${port}${path}` };
  }
  function parseControllerInput(raw) {
    let s = String(raw == null ? "" : raw).trim();
    if (!s) return { ok: false, error: "请填写 Clash 外部控制器地址（例如 127.0.0.1:9097）" };
    if (/^\d{2,5}$/.test(s)) s = "127.0.0.1:" + s;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "http://" + s;
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, error: "外部控制器地址格式不对，应类似 127.0.0.1:9097" }; }
    if (u.protocol !== "http:") return { ok: false, error: "外部控制器地址只支持 http:// 本机回环地址（例如 http://127.0.0.1:9097）" };
    const host = (u.hostname || "").toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost") return { ok: false, error: "外部控制器地址必须是本机地址（127.0.0.1 或 localhost），不能填远程 IP" };
    if (u.pathname && u.pathname !== "/") return { ok: false, error: "只需要填地址和端口，不要带路径或后缀" };
    if (!u.port) return { ok: false, error: "缺少端口：请填写完整地址 + 端口（Clash Verge 里一般是 127.0.0.1:9097）" };
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: "端口应在 1–65535 之间" };
    return { ok: true, host, port, url: `http://${host}:${port}` };
  }
  function validBasePort(v) {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1024 && n <= 65000 ? n : 17890;
  }
  const MODE_SHORT = { aggregate_cache: "聚合 + 缓存", aggregate: "只聚合", cache: "只缓存", off: "关闭" };

  function wizardEnsureDefaults() {
    const d = state.draft;
    d.mode = "aggregate_cache";
    d.connection_mode = "clash";
    if (![256, 512, 1024, 2048].includes(Number(d.cache_capacity_mib))) d.cache_capacity_mib = 512;
    if (!["hybrid", "memory"].includes(d.cache_mode)) d.cache_mode = "hybrid";
    if (!["moderate", "balanced", "fast"].includes(d.target_mode)) d.target_mode = "balanced";
    if (!["supplement", "balanced"].includes(d.allocation_mode)) d.allocation_mode = "supplement";
    d.listener_base_port = validBasePort(d.listener_base_port);
    d.media_hosts = (d.media_hosts || []).map((x) => String(x || "").trim()).filter(Boolean);
    if (!d.exits || d.exits.length !== 4) d.exits = normalizeExits(d.exits);
    d.exits[0].enabled = true;
  }
  function wizardDraftServerValid() {
    const d = state.draft;
    if (!d) return false;
    const sp = parseServerInput(d.emby_url || "");
    return sp.ok && sp.scheme === "https";
  }
  function wizardDraftMediaValid() {
    const d = state.draft;
    if (!d) return false;
    const mh = (d.media_hosts || []).map((h) => String(h || "").trim().toLowerCase()).filter(Boolean);
    return mh.length > 0 && isValidMediaHost(mh[0]);
  }
  function wizardLinesErrors() {
    const d = state.draft;
    const errs = [];
    const enabled = d.exits.filter((e) => e.enabled);
    if (!enabled.length) return ["至少启用 P1 一条线路"];
    let expect = 1;
    for (const e of enabled) {
      if (e.slot !== expect) { errs.push("线路必须从 P1 开始连续启用"); break; }
      expect++;
    }
    const seen = new Map();
    for (const e of enabled) {
      if (!e.node) errs.push(`P${e.slot} 还没有选择节点`);
      else if (seen.has(e.node)) errs.push(`节点「${e.node}」被 P${seen.get(e.node)} 和 P${e.slot} 重复选择，请换一个`);
      else seen.set(e.node, e.slot);
    }
    return errs;
  }
  function wizardSummaryHtml() {
    const d = state.draft;
    const items = [];
    items.push(`<div class="it"><span class="k">Emby 服务器</span><span class="v mono">${esc(d.emby_url || "-")}</span></div>`);
    items.push(`<div class="it"><span class="k">媒体主机</span><span class="v mono">${esc((d.media_hosts || []).join("、") || "-")}</span></div>`);
    items.push(`<div class="it"><span class="k">本机播放地址</span><span class="v mono">http://127.0.0.1:18096</span></div>`);
    for (const e of d.exits || []) {
      if (!e.enabled) continue;
      items.push(`<div class="it"><span class="k">P${e.slot} 线路${e.slot === 1 ? "（主线路）" : ""}</span><span class="v">${esc(e.node || "-")}</span></div>`);
    }
    items.push(`<div class="it"><span class="k">缓存</span><span class="v">${esc(d.cache_capacity_mib)} MiB · ${d.cache_mode === "memory" ? "纯内存" : "混合"}</span></div>`);
    items.push(`<div class="it"><span class="k">调度</span><span class="v">${esc(TARGET_LABEL[d.target_mode] || d.target_mode)} · ${d.allocation_mode === "balanced" ? "均衡分配" : "优先级补足"}</span></div>`);
    return `<div class="wnote ok"><div class="wt">配置检查通过</div><div>控制器、扩展组、所选节点与缓存设置均已通过检查。</div><div class="wsummary">${items.join("")}</div><div class="small muted mt8">点击下方「应用并重启」会停止并重启核心；正在播放时可能中断。失败会自动恢复上一份可用配置。</div></div>`;
  }

  function initWizard() {
    const d = state.draft;
    state.wizard = {
      step: 1, mediaSame: true, lastServerHost: "",
      controllerOk: false, probeOk: false, probeView: state.clash || null,
      testing: false, testingKind: null,
      err1: "", err3: "", g6Errs: [], finalOk: false,
    };
    if (d.exits && d.exits[0]) d.exits[0].enabled = true;
    const applied = state.store && state.store.applied;
    const appliedClash = applied && (applied.mode === "aggregate_cache" || applied.mode === "aggregate") && applied.connection_mode === "clash";
    if (appliedClash && state.clash && state.clash.state === "ok") {
      state.wizard.controllerOk = true;
      state.wizard.probeOk = true;
      state.wizard.probeView = state.clash;
    }
    syncWizardInputsFromDraft();
  }
  function syncWizardInputsFromDraft() {
    const w = state.wizard, d = state.draft;
    if (!w || !d) return;
    const sp = parseServerInput(d.emby_url || "");
    w.lastServerHost = sp.ok ? sp.host : "";
    if ($("#g-host")) $("#g-host").value = sp.ok ? (sp.scheme === "https" ? sp.host : `${sp.scheme}://${sp.host}${sp.path || ""}`) : "";
    if ($("#g-port")) $("#g-port").value = sp.ok ? String(sp.port) : "443";
    const mh = (d.media_hosts || []).filter(Boolean);
    if (!mh.length) { w.mediaSame = true; if ($("#g-media-host")) $("#g-media-host").value = ""; }
    else if (sp.ok && String(mh[0]).toLowerCase() === sp.host) { w.mediaSame = true; if ($("#g-media-host")) $("#g-media-host").value = mh[0]; }
    else { w.mediaSame = false; if ($("#g-media-host")) $("#g-media-host").value = mh[0]; }
    const cp = parseControllerInput(d.controller_url || "");
    if ($("#g-controller")) $("#g-controller").value = cp.ok ? `${cp.host}:${cp.port}` : (d.controller_url || "");
    if ($("#g-capacity")) $("#g-capacity").value = String(d.cache_capacity_mib || 512);
    if ($("#g-cache-mode")) $("#g-cache-mode").value = d.cache_mode || "hybrid";
  }
  function syncAdvancedFromDraft() {
    if (!state.draft) return;
    renderStaticFromDraft();
    renderClashView(state.clash, $("#clash-config-status"), false);
    renderExits();
    renderErrors();
    renderConfigChrome();
    renderApplyBar();
  }
  function wizardReadServer(requireHttps) {
    const raw = $("#g-host").value.trim();
    const pf = $("#g-port").value.trim();
    const sp = parseServerInput(raw);
    if (!sp.ok) return sp;
    let port = sp.port;
    if (pf !== "") {
      const n = Number(pf);
      if (!Number.isInteger(n) || n < 1 || n > 65535) return { ok: false, error: "端口应为 1–65535 的数字" };
      port = n;
    }
    if (requireHttps && sp.scheme !== "https") return { ok: false, error: "聚合模式要求服务器地址使用 https（例如 https://wfc.vban.xyz:443）。如只有 http，请改用不需要聚合的工作模式。" };
    return { ok: true, scheme: sp.scheme, host: sp.host, port, path: sp.path, url: `${sp.scheme}://${sp.host}:${port}${sp.path}` };
  }
  function wizardReadMedia() {
    const w = state.wizard;
    const srv = wizardReadServer(false);
    let srvHost = srv.ok ? srv.host : "";
    if (!srvHost) {
      const dp = parseServerInput((state.draft && state.draft.emby_url) || "");
      srvHost = dp.ok ? dp.host : "";
    }
    if (w.mediaSame) {
      if (!srvHost) return { ok: false, error: "请先填写有效的服务器地址" };
      if (!isValidMediaHost(srvHost)) return { ok: false, error: `服务器域名「${srvHost}」不能直接作为媒体主机，请选择「不一样，单独填写」并填写实际媒体域名（例如 6i6i6.com）` };
      return { ok: true, host: srvHost };
    }
    const h = normalizeMediaHost($("#g-media-host").value);
    if (!h) return { ok: false, error: "请填写实际播放的媒体域名（例如 6i6i6.com）" };
    if (!isValidMediaHost(h)) return { ok: false, error: "媒体地址格式不正确：只需域名，例如 6i6i6.com（粘贴完整链接会自动提取域名）" };
    return { ok: true, host: h };
  }
  function wizardAccessibleMax() {
    const w = state.wizard;
    if (!w) return 1;
    if (!wizardDraftServerValid() || !wizardDraftMediaValid()) return 1;
    if (!w.probeOk || w.testing) return 2;
    if (wizardLinesErrors().length) return 2;
    return 3;
  }
  function wizardApplyProbeView(view) {
    const w = state.wizard;
    if (!w) return;
    w.probeView = view || null;
    const st = view && view.state ? view.state : "";
    w.controllerOk = CONTROLLER_OK_STATES.includes(st);
    w.probeOk = st === "ok";
  }
  function wizardFinalValid() {
    const w = state.wizard;
    return !!(w && w.probeOk && !w.testing && !wizardLinesErrors().length && !localValidate(state.draft).length);
  }
  function diagnoseProbeFailure(v) {
    const s = (v && v.state) || "";
    if (s === "invalid_url") return { title: "外部控制器地址格式不对", detail: "请填写本机地址加端口，例如 127.0.0.1:9097 或 http://127.0.0.1:9097。", step: 2 };
    if (s === "unreachable") return { title: "连不上 Clash 外部控制器", detail: "请确认 Clash Verge Rev 正在运行，并在「设置 → 外部控制」中开启 HTTP 外部控制器；端口通常为 127.0.0.1:9097，而不是混合端口 7890。", step: 2 };
    if (s === "unauthorized") return { title: "密钥（Secret）不正确", detail: "地址可以连上，但 Clash 拒绝了密钥。请重新复制「密钥 / Secret」粘贴后再试。", step: 2 };
    if (s === "script_missing") return { title: "控制器和密钥正确，但扩展配置尚未生效", detail: "请按下方说明把完整扩展配置粘贴到 Clash Verge Rev 并应用，然后重新验证。", step: 2 };
    if (s === "partial_script") return { title: "扩展配置不完整", detail: "请重新复制完整扩展配置，覆盖原有扩展脚本并保存应用，然后重新验证。", step: 2 };
    if (s === "waiting_nodes") return { title: "扩展已生效，但策略组暂无可用节点", detail: "请等待 Clash 的订阅或节点 Provider 加载完成，再重新验证。", step: 2 };
    return { title: "验证失败：" + (CLASH_LABEL[s] || s || "未知原因"), detail: (v && v.message) || "请检查 Clash 运行状态与外部控制器设置后重试。", step: 2 };
  }
  function goStep(n) {
    const w = state.wizard;
    if (!w) return;
    n = Math.max(1, Math.min(3, Number(n) || 1));
    const max = wizardAccessibleMax();
    if (n > max) {
      const errs = wizardLinesErrors();
      toast(n === 3 && w.probeOk && errs.length ? errs[0] : "请先完成前面的步骤", true);
      return;
    }
    w.step = n;
    renderWizard();
    const main = $("#main-scroll"); if (main) main.scrollTop = 0;
  }

  function renderWizard() {
    const w = state.wizard, d = state.draft;
    if (!w || !d) return;
    const max = wizardAccessibleMax();
    if (w.step > max) w.step = Math.max(1, max);

    const bn = $("#g-applied-banner");
    const ap = state.store && state.store.applied;
    if (ap) {
      bn.classList.remove("hidden");
      bn.innerHTML = `<div>当前已生效：<b>${esc(MODE_SHORT[ap.mode] || ap.mode || "-")}</b> · 服务器 <span class="mono">${esc(ap.emby_url || "-")}</span> · 本地播放地址 <span class="mono">http://127.0.0.1:18096</span>。继续操作不会立即生效，最后需点击「应用并重启」。</div>`;
    } else { bn.classList.add("hidden"); bn.innerHTML = ""; }
    const note = $("#g-mode-note");
    if (d.mode !== "aggregate_cache" || d.connection_mode !== "clash") {
      note.classList.remove("hidden");
      note.innerHTML = `<div>当前草稿为「${esc(MODE_SHORT[d.mode] || d.mode || "-")} / ${d.connection_mode === "manual" ? "手动 SOCKS5" : "Clash 控制器"}」。继续引导会切回推荐的「聚合 + 缓存 + Clash Verge」；如确需其他模式，请在「设置」中修改。</div>`;
    } else { note.classList.add("hidden"); note.innerHTML = ""; }

    const done = {
      1: wizardDraftServerValid() && wizardDraftMediaValid(),
      2: w.probeOk && !wizardLinesErrors().length,
      3: wizardFinalValid(),
    };
    $$("#g-stepper button").forEach((btn) => {
      const s = Number(btn.dataset.step);
      const locked = s > max;
      btn.disabled = locked;
      btn.classList.toggle("active", s === w.step);
      btn.classList.toggle("done", !!done[s] && s !== w.step);
      const nEl = btn.querySelector(".n");
      if (nEl) nEl.textContent = done[s] && s !== w.step ? "✓" : String(s);
    });
    $$("#pane-guide .wcard").forEach((el) => el.classList.toggle("hidden", Number(el.dataset.wstep) !== w.step));

    renderWizardStep1();
    renderWizardStep2();
    renderWizardStep3();
  }

  function renderWizardStep1() {
    const w = state.wizard, d = state.draft;
    const res = wizardReadServer(false);
    const prev = $("#g1-preview");
    if (prev) {
      if (res.ok) prev.innerHTML = `将保存为：<span class="mono">${esc(res.url)}</span>` + (res.scheme !== "https" ? ` <span class="pill warn">聚合模式要求 HTTPS</span>` : "");
      else if ($("#g-host") && $("#g-host").value.trim()) prev.innerHTML = `<span class="muted">${esc(res.error)}</span>`;
      else prev.innerHTML = "";
    }
    if ($("#g1-err")) $("#g1-err").innerHTML = w.err1 ? `<div class="wnote err">${wnoteText(w.err1)}</div>` : "";
    $$("#g-media-seg button").forEach((b) => b.classList.toggle("active", (b.dataset.m === "same") === w.mediaSame));
    $("#g2-same").classList.toggle("hidden", !w.mediaSame);
    $("#g2-custom").classList.toggle("hidden", w.mediaSame);
    const srv = wizardReadServer(true);
    const draftSp = parseServerInput(d.emby_url || "");
    const srvHost = srv.ok ? srv.host : (draftSp.ok ? draftSp.host : "");
    if ($("#g2-same-host")) $("#g2-same-host").textContent = srvHost || "—（请先填写服务器地址）";
    const extras = (d.media_hosts || []).slice(1).filter(Boolean);
    if ($("#g2-extra")) $("#g2-extra").textContent = extras.length ? `已保留其他媒体主机：${extras.join("、")}（可在「设置 → 服务器」修改）` : "";
    const mres = wizardReadMedia();
    const flow = $("#g2-flow");
    if (flow) {
      if (srv.ok && mres.ok) {
        const diff = srv.host !== mres.host;
        flow.innerHTML = `<div class="small"><b>播放链路：</b>播放器 → <span class="mono">http://127.0.0.1:18096</span> → 多线路聚合 → <span class="mono">${esc(srv.url)}</span></div>
          <div class="small muted mt8">实际媒体主机：<span class="mono">${esc(mres.host)}</span>${diff ? "（与服务器不同，程序会自动改写媒体请求到本机入口）" : "（与服务器相同）"}</div>`;
      } else flow.innerHTML = `<div class="small muted">完成服务器与媒体地址后，这里会显示最终播放链路。</div>`;
    }
    if ($("#g2-err")) $("#g2-err").innerHTML = w.err1 ? "" : "";
  }

  function renderWizardLines() {
    const d = state.draft, w = state.wizard;
    const box = $("#g6-nodes");
    if (!box) return;
    const v = state.clash || w.probeView;
    const groups = v && v.state === "ok" && Array.isArray(v.groups) ? v.groups : [];
    if (!groups.length) { box.innerHTML = `<div class="wnote">还没有读取到节点列表，请先验证控制器连接。</div>`; return; }
    // P1 默认选中第一个可用节点，减少一次手动操作
    const p1g = groups.find((x) => Number(x.slot) === 1);
    if (p1g && Array.isArray(p1g.candidates) && p1g.candidates.length && !d.exits[0].node) {
      d.exits[0].node = p1g.candidates[0];
      d.exits[0].enabled = true;
      scheduleDraftSave();
    }
    let html = `<div class="wlines">`;
    for (const e of d.exits) {
      const g = groups.find((x) => Number(x.slot) === e.slot) || {};
      const cands = Array.isArray(g.candidates) ? g.candidates : [];
      const isP1 = e.slot === 1;
      const checked = isP1 ? true : !!e.enabled;
      let opts = `<option value="">— 请选择节点 —</option>`;
      if (e.node && cands.indexOf(e.node) < 0) opts += `<option value="${esc(e.node)}" selected>${esc(e.node)}（当前已选，不在可用列表）</option>`;
      for (const n of cands) opts += `<option value="${esc(n)}"${n === e.node ? " selected" : ""}>${esc(n)}</option>`;
      html += `<div class="wline ${checked ? "on" : ""}" data-wslot="${e.slot}">
        <div class="wline-l">
          <label class="wcheck"><input type="checkbox" data-wnode-enable="${e.slot}" ${checked ? "checked" : ""} ${isP1 ? "disabled" : ""} /> <b>P${e.slot}</b> ${isP1 ? '<span class="badge info">主线路</span>' : ""}</label>
          ${checked ? "" : '<span class="small muted">未启用</span>'}
        </div>
        <div class="wline-r">
          <select data-wnode-select="${e.slot}" ${(!checked || !cands.length) ? "disabled" : ""}>${opts}</select>
        </div>
      </div>`;
    }
    html += `</div>`;
    box.innerHTML = html;
    $$("#g6-nodes [data-wnode-enable]").forEach((cb) => {
      cb.onchange = () => {
        const slot = Number(cb.dataset.wnodeEnable);
        if (cb.checked) { for (let i = 1; i <= slot; i++) d.exits[i - 1].enabled = true; }
        else { for (let i = slot; i <= 4; i++) d.exits[i - 1].enabled = false; }
        d.exits[0].enabled = true;
        w.g6Errs = [];
        scheduleDraftSave();
        renderExits();
        renderWizard();
      };
    });
    $$("#g6-nodes [data-wnode-select]").forEach((sel) => {
      sel.onchange = () => {
        const slot = Number(sel.dataset.wnodeSelect);
        const e = d.exits[slot - 1];
        if (e) e.node = sel.value;
        w.g6Errs = [];
        scheduleDraftSave();
        renderExits();
        renderWizard();
      };
    });
  }

  function renderWizardStep2() {
    const w = state.wizard;
    const testing = !!w.testing;
    const connecting = w.testing && w.testingKind === "connect";
    const btn = $("#g-connect-btn");
    if (btn) { btn.disabled = testing; btn.textContent = connecting ? "正在验证控制器…" : (w.probeOk ? "重新验证连接" : "验证控制器连接"); }
    if ($("#g3-err")) $("#g3-err").innerHTML = w.err3 ? `<div class="wnote err">${wnoteText(w.err3)}</div>` : "";
    const resBox = $("#g5-result");
    if (resBox) {
      if (testing) resBox.innerHTML = `<div class="wnote info">正在测试 Clash 控制器、密钥与扩展配置…</div>`;
      else if (!w.probeView) resBox.innerHTML = "";
      else if (w.probeOk) {
        const v = w.probeView;
        const groups = v.groups || [];
        const counts = groups.map((g) => (g.candidates || []).length);
        const minN = counts.length ? Math.min.apply(null, counts) : 0;
        const maxN = counts.length ? Math.max.apply(null, counts) : 0;
        const nodeText = minN === maxN ? `每组候选节点 ${maxN} 个` : `每组候选节点 ${minN}–${maxN} 个`;
        resBox.innerHTML = `<div class="wnote ok"><div class="wt">连接成功，扩展配置已生效</div><div>已连接 Clash 控制器（Mihomo <span class="mono">${esc(v.version || "-")}</span>），4 个 EmbyBond 策略组均已就绪，${nodeText}。</div></div>`;
      } else {
        const diag = diagnoseProbeFailure(w.probeView);
        resBox.innerHTML = `<div class="wnote err"><div class="wt">${esc(diag.title)}</div><div>${wnoteText(diag.detail)}</div></div>`;
      }
    }
    const ext = $("#g-ext-block");
    if (ext) ext.classList.toggle("hidden", !(w.controllerOk && !w.probeOk && !testing));
    const lines = $("#g-lines-block");
    if (lines) lines.classList.toggle("hidden", !w.probeOk);
    if (w.probeOk && !testing) renderWizardLines();
    const errs = w.g6Errs && w.g6Errs.length ? w.g6Errs : (w.probeOk ? wizardLinesErrors() : []);
    if ($("#g6-err")) $("#g6-err").innerHTML = errs.length ? `<div class="wnote err"><ul>${errs.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>` : "";
    const next = $("#g-step2-next");
    if (next) next.disabled = testing || !w.probeOk || wizardLinesErrors().length > 0;
  }

  function renderWizardStep3() {
    const w = state.wizard, d = state.draft;
    $$("#g-target-seg button").forEach((b) => b.classList.toggle("active", b.dataset.gtarget === (d.target_mode || "balanced")));
    $$("#g-alloc-seg button").forEach((b) => b.classList.toggle("active", b.dataset.galloc === (d.allocation_mode || "supplement")));
    if ($("#g-capacity")) $("#g-capacity").value = String(d.cache_capacity_mib || 512);
    if ($("#g-cache-mode")) $("#g-cache-mode").value = d.cache_mode || "hybrid";
    const errs = [];
    for (const e of wizardLinesErrors()) if (errs.indexOf(e) < 0) errs.push(e);
    for (const e of localValidate(d)) if (errs.indexOf(e) < 0) errs.push(e);
    const box = $("#g-summary");
    if (box) box.innerHTML = errs.length
      ? `<div class="wnote err"><div class="wt">配置检查未通过</div><ul>${errs.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`
      : wizardSummaryHtml();
    const ap = $("#g-apply");
    if (ap) { ap.disabled = errs.length > 0 || !w.probeOk || w.testing; ap.textContent = state.applying ? "正在应用…" : "应用并重启"; }
  }

  async function wizardCallProbe() {
    const secret = secretValue();
    const view = await invoke("clash_probe", {
      controllerUrl: state.draft.controller_url,
      secret,
      draft: state.draft,
    });
    state.clash = view;
    if (secret && CONTROLLER_OK_STATES.includes(view.state) && state.bootstrap) {
      state.bootstrap.has_secret = true;
      clearSecretInputs();
    }
    renderSecretState();
    wizardApplyProbeView(view);
    return view;
  }

  async function wizardNext1() {
    const w = state.wizard;
    w.err1 = "";
    const res = wizardReadServer(true);
    if (!res.ok) { w.err1 = res.error; renderWizard(); return; }
    const mres = wizardReadMedia();
    if (!mres.ok) { w.err1 = mres.error; renderWizard(); return; }
    const d = state.draft;
    d.emby_url = res.url;
    d.mode = "aggregate_cache";
    d.connection_mode = "clash";
    const rest = (d.media_hosts || []).slice(1).filter((h) => h && h !== mres.host);
    d.media_hosts = [mres.host, ...rest];
    wizardEnsureDefaults();
    w.lastServerHost = res.host;
    $("#g-host").value = res.host;
    $("#g-port").value = String(res.port);
    renderStaticFromDraft();
    scheduleDraftSave();
    await saveDraftNow();
    goStep(2);
  }

  async function wizardRunTest() {
    const w = state.wizard;
    if (w.testing) return;
    w.err3 = "";
    const cp = parseControllerInput($("#g-controller").value);
    if (!cp.ok) { w.err3 = cp.error; w.controllerOk = false; w.probeOk = false; renderWizard(); return; }
    const d = state.draft;
    d.controller_url = cp.url;
    d.mode = "aggregate_cache";
    d.connection_mode = "clash";
    wizardEnsureDefaults();
    w.testing = true;
    w.testingKind = "test";
    w.probeView = null;
    w.probeOk = false;
    w.g6Errs = [];
    renderWizard();
    try {
      await saveDraftNow();
      const view = await wizardCallProbe();
      if (view.state === "ok") toast("已连接 Clash，扩展配置已生效");
      else if (CONTROLLER_OK_STATES.includes(view.state)) toast("控制器连接成功，请按说明配置扩展脚本", false);
      else toast("验证未通过：请查看页面中的原因", true);
    } catch (e) {
      w.probeView = { state: "error", message: String(e), groups: [], warnings: [] };
      w.controllerOk = false; w.probeOk = false;
      w.err3 = "验证失败：" + String(e);
      toast("验证失败：" + e, true);
    } finally {
      w.testing = false; w.testingKind = null;
      renderSecretState();
      renderClashDependent();
    }
  }

  function wireWizard() {
    const pane = $("#pane-guide");
    if (!pane) return;
    $$("#g-stepper button").forEach((btn) => { btn.onclick = () => goStep(Number(btn.dataset.step)); });

    // 步骤 1
    const hostEl = $("#g-host"), portEl = $("#g-port");
    hostEl.addEventListener("input", () => {
      const w = state.wizard; if (!w) return;
      w.err1 = "";
      const sp = parseServerInput(hostEl.value);
      if (sp.ok && sp.rawPortPort) portEl.value = String(sp.rawPortPort);
      const res = wizardReadServer(false);
      if (res.ok) {
        const oldHost = w.lastServerHost || "";
        state.draft.emby_url = res.url;
        if (w.mediaSame) {
          const mh = state.draft.media_hosts || [];
          if (!mh.length || String(mh[0]).toLowerCase() === oldHost || String(mh[0]).toLowerCase() === res.host) state.draft.media_hosts = [res.host, ...mh.slice(1)];
        }
        w.lastServerHost = res.host;
        renderStaticFromDraft();
        scheduleDraftSave();
      }
      renderWizardStep1();
    });
    hostEl.addEventListener("blur", () => {
      const sp = parseServerInput(hostEl.value);
      if (sp.ok) {
        hostEl.value = sp.scheme === "https" ? sp.host : `${sp.scheme}://${sp.host}${sp.path || ""}`;
        const res = wizardReadServer(false);
        if (res.ok && portEl) portEl.value = String(res.port);
      }
      renderWizardStep1();
    });
    portEl.addEventListener("input", () => {
      const w = state.wizard; if (!w) return;
      w.err1 = "";
      const res = wizardReadServer(false);
      if (res.ok) { state.draft.emby_url = res.url; renderStaticFromDraft(); scheduleDraftSave(); }
      renderWizardStep1();
    });
    hostEl.addEventListener("keydown", (e) => { if (e.key === "Enter") wizardNext1(); });
    portEl.addEventListener("keydown", (e) => { if (e.key === "Enter") wizardNext1(); });
    $("#g1-next").onclick = wizardNext1;

    $$("#g-media-seg button").forEach((b) => {
      b.onclick = () => {
        const w = state.wizard; if (!w) return;
        w.mediaSame = b.dataset.m === "same";
        w.err1 = "";
        if (w.mediaSame) {
          const s = wizardReadServer(false);
          if (s.ok) {
            const rest = (state.draft.media_hosts || []).slice(1).filter((h) => h && h !== s.host);
            state.draft.media_hosts = [s.host, ...rest];
            renderStaticFromDraft(); scheduleDraftSave();
          }
        } else if (!$("#g-media-host").value.trim()) {
          const s = wizardReadServer(false);
          if (s.ok) $("#g-media-host").value = s.host;
        }
        renderWizardStep1();
      };
    });
    $("#g-media-host").addEventListener("input", () => {
      const w = state.wizard; if (!w) return;
      w.err1 = "";
      const h = normalizeMediaHost($("#g-media-host").value);
      if (h && isValidMediaHost(h)) {
        const rest = (state.draft.media_hosts || []).slice(1).filter((x) => x && x !== h);
        state.draft.media_hosts = [h, ...rest];
        renderStaticFromDraft();
        scheduleDraftSave();
      }
      renderWizardStep1();
    });

    // 步骤 2
    $("#g-controller").addEventListener("input", () => {
      const w = state.wizard; if (!w) return;
      w.controllerOk = false; w.probeOk = false; w.err3 = ""; w.probeView = null;
      const cp = parseControllerInput($("#g-controller").value);
      if (cp.ok) { state.draft.controller_url = cp.url; renderStaticFromDraft(); scheduleDraftSave(); }
      renderWizardStep2();
    });
    $("#g-secret").addEventListener("input", () => {
      const w = state.wizard; if (!w) return;
      w.controllerOk = false; w.probeOk = false; w.err3 = ""; w.probeView = null;
      renderWizardStep2();
    });
    $("#g-controller").addEventListener("keydown", (e) => { if (e.key === "Enter") wizardRunTest(); });
    $("#g-secret").addEventListener("keydown", (e) => { if (e.key === "Enter") wizardRunTest(); });
    $("#g-connect-btn").onclick = () => wizardRunTest();
    $("#g4-copy").onclick = async () => {
      try {
        const base = validBasePort(state.draft.listener_base_port);
        const res = await invoke("get_extension_script", { portBase: base });
        state.lastScript.full = res.full;
        const ok = await copyText(res.full);
        const btn = $("#g4-copy");
        if (ok) {
          toast("已复制完整扩展配置，请到 Clash Verge Rev 的扩展脚本编辑框粘贴并保存");
          btn.textContent = "已复制 ✓";
          clearTimeout(state.wizard.copyTimer);
          state.wizard.copyTimer = setTimeout(() => { const b = $("#g4-copy"); if (b) b.textContent = "复制完整扩展配置"; }, 2200);
        } else toast("复制失败，请点「查看内容」手动全选复制", true);
      } catch (e) { state.wizard.err3 = "生成扩展配置失败：" + String(e); renderWizardStep2(); }
    };
    $("#g4-view").onclick = () => showScript("full");
    $("#g4-next").onclick = async () => { await saveDraftNow(); await wizardRunTest(); };
    $("#g-step2-back").onclick = () => goStep(1);
    $("#g-step2-next").onclick = async () => {
      const w = state.wizard; if (w.testing) return;
      const errs = wizardLinesErrors();
      if (errs.length) { w.g6Errs = errs; renderWizardStep2(); toast(errs[0], true); return; }
      await saveDraftNow();
      goStep(3);
    };

    // 步骤 3
    $("#g-step3-back").onclick = () => goStep(2);
    $("#g-capacity").onchange = (e) => { state.draft.cache_capacity_mib = Number(e.target.value); renderStaticFromDraft(); scheduleDraftSave(); renderWizardStep3(); };
    $("#g-cache-mode").onchange = (e) => { state.draft.cache_mode = e.target.value; renderStaticFromDraft(); scheduleDraftSave(); renderWizardStep3(); };
    $$("#g-target-seg button").forEach((b) => {
      b.onclick = () => { state.draft.target_mode = b.dataset.gtarget; renderStaticFromDraft(); scheduleDraftSave(); renderWizardStep3(); };
    });
    $$("#g-alloc-seg button").forEach((b) => {
      b.onclick = () => { state.draft.allocation_mode = b.dataset.galloc; renderStaticFromDraft(); scheduleDraftSave(); renderWizardStep3(); };
    });
    $("#g-apply").onclick = () => onApply();
  }

    // ------------------------------------------------------------------ actions
  function secretValue() {
    const g = $("#g-secret") ? $("#g-secret").value.trim() : "";
    const f = $("#f-secret") ? $("#f-secret").value.trim() : "";
    return g || f || null;
  }
  function clearSecretInputs() {
    if ($("#g-secret")) $("#g-secret").value = "";
    if ($("#f-secret")) $("#f-secret").value = "";
  }

  // 统一处理后端返回的探测/核对视图：更新展示、密钥保存状态与引导页步骤状态
  function applyProbeOutcome(view, secretProvided) {
    state.clash = view;
    if (secretProvided && CONTROLLER_OK_STATES.includes(view.state) && state.bootstrap) {
      state.bootstrap.has_secret = true;
      clearSecretInputs();
    }
    renderSecretState();
    if (state.wizard && !state.wizard.testing) wizardApplyProbeView(view);
    renderClashDependent();
  }

  async function doProbe() {
    const btn = $("#btn-clash-probe");
    btn.disabled = true;
    try {
      syncDraftFromInputs();
      const secret = secretValue();
      const view = await invoke("clash_probe", {
        controllerUrl: state.draft.controller_url,
        secret,
        draft: state.draft,
      });
      applyProbeOutcome(view, !!secret);
      if (view.state === "ok") toast("已连接 Clash，读取到扩展组与节点列表");
      else toast(view.message || ("Clash 状态：" + view.state), true);
    } catch (e) {
      toast("测试连接失败：" + e, true);
    } finally {
      btn.disabled = false;
    }
  }

  function syncDraftFromInputs() {
    const d = state.draft;
    d.emby_url = $("#f-emby-url").value.trim();
    d.controller_url = $("#f-controller-url").value.trim();
    const pb = Number($("#f-port-base").value);
    d.listener_base_port = isFinite(pb) && pb > 0 ? pb : 17890;
    d.cache_capacity_mib = Number($("#f-capacity").value) || 512;
    d.cache_mode = $("#f-cache-mode").value;
    d.media_hosts = $("#f-media-hosts").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    d.target_mode = $("#f-target-mode").value;
    d.allocation_mode = $("#f-allocation-mode").value;
    d.autostart = $("#f-autostart").checked;
  }

  async function onApply() {
    syncDraftFromInputs();
    const errs = localValidate(state.draft);
    if (errs.length) {
      state.localErrors = errs;
      state.errorsOverride = null;
      renderErrors();
      if (isGuideActive() && state.wizard) {
        state.wizard.g6Errs = errs;
        renderWizard();
      } else {
        switchTab("settings");
        switchSettingsSection(/Emby 服务器/.test(errs[0]) ? "server" : /媒体主机/.test(errs[0]) ? "server" : /缓存/.test(errs[0]) ? "cache" : "lines");
      }
      toast("请先修正配置问题：" + errs[0], true);
      return;
    }
    const g = gatherMedia(state.status);
    const playing = !!(g.active);
    showConfirm(
      "应用并重启",
      (playing ? "当前正在播放，应用并重启会中断正在进行的播放。\n" : "") +
        "将按新配置停止并重启核心。若使用 Clash 模式，会写入专属策略组选中项并读回校验；失败时自动恢复上一份可用配置。确认应用？",
      async () => {
        closeConfirm();
        state.applying = true;
        renderApplyBar();
        const btn = $("#g-apply");
        if (btn) { btn.disabled = true; btn.textContent = "正在应用…"; }
        try {
          const secret = secretValue();
          const res = await invoke("apply_settings", { draft: state.draft, secret });
          if (res.secret_persisted === true) {
            state.bootstrap.has_secret = true;
            clearSecretInputs();
          }
          if (res.store) state.store = res.store;
          if (res.clash) state.clash = res.clash;
          if (res.core && state.bootstrap) state.bootstrap.core = res.core;
          if (res.store && res.store.applied) {
            state.draft = cloneSettings(res.store.applied);
            clearSecretInputs();
          }
          renderConfig();
          if (res.ok) {
            if (state.wizard && res.store && res.store.applied) {
              wizardApplyProbeView(res.clash || state.clash);
              state.wizard.finalOk = true;
              syncWizardInputsFromDraft();
              renderWizard();
            }
            state.errorsOverride = `<span class="pill ok">已应用</span> <span class="muted">${esc(res.message)}</span>` + (res.warnings && res.warnings.length ? ` <span class="pill warn">${res.warnings.length} 条提示</span>` : "");
            renderErrors();
            renderApplyBar();
            toast("已应用并启动：" + res.message);
            if (res.warnings && res.warnings.length) toast("提示：" + res.warnings.join("；"), false);
            await pollOnce();
            switchTab("overview");
          } else {
            const errList = res.errors && res.errors.length ? `<ul>${res.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : "";
            state.errorsOverride = `<span class="pill err">未应用</span> <span class="muted">${esc(res.message || "")}</span>` + errList;
            if (state.wizard) {
              state.wizard.g6Errs = res.errors && res.errors.length ? res.errors : [res.message || "应用失败，请检查配置"];
              renderWizard();
            }
            renderErrors();
            toast("未应用：" + (res.message || "请检查配置"), true);
          }
        } catch (e) {
          toast("应用失败：" + e, true);
        } finally {
          state.applying = false;
          renderApplyBar();
          if (btn) { btn.textContent = "应用并重启"; renderWizardStep3(); }
          setTimeout(() => { state.errorsOverride = null; renderErrors(); }, 9000);
        }
      }
    );
  }

  async function showScript(kind) {
    try {
      syncDraftFromInputs();
      const res = await invoke("get_extension_script", { portBase: state.draft.listener_base_port });
      state.lastScript.full = res.full;
      state.lastScript.snippet = res.snippet;
      const isFull = kind === "full";
      $("#script-modal-title").textContent = isFull ? "Clash Verge Rev 扩展脚本（完整）" : "合并片段（已有扩展脚本时使用）";
      $("#script-modal-desc").textContent = isFull
        ? `适用于空白/新建的扩展脚本：在 Clash Verge Rev 的「订阅」页，对正在使用的配置右键 →「编辑扩展脚本」（或「全局扩展脚本」），粘贴完整内容、保存并点一下该配置应用。端口：${res.port_base + 1}–${res.port_base + 4}。`
        : `若已有扩展脚本：先在 Clash Verge Rev 中备份原脚本，把下方函数粘贴到脚本末尾（不要重复定义 main），并在你的 main(config) 返回前加入 config = addEmbyBond(config); 然后保存并应用配置。端口：${res.port_base + 1}–${res.port_base + 4}。`;
      $("#script-text").value = isFull ? res.full : res.snippet;
      $("#modal-script").classList.add("show");
    } catch (e) {
      toast("生成脚本失败：" + e, true);
    }
  }

// ------------------------------------------------------------------ wire events
  function wire() {
    $$(".nav-item").forEach((b) => { b.onclick = () => switchTab(b.dataset.nav); });
    const guideBtn = $("#btn-open-guide");
    if (guideBtn) guideBtn.onclick = () => switchTab("guide");
    const guideBack = $("#guide-back");
    if (guideBack) guideBack.onclick = () => switchTab((state.store && state.store.applied) ? "overview" : "settings");
    $$(".subnav-item").forEach((b) => { b.onclick = () => switchSettingsSection(b.dataset.set); });
    document.addEventListener("click", (e) => {
      const t = e.target && e.target.closest ? e.target.closest("[data-goto-tab]") : null;
      if (t) { switchTab(t.dataset.gotoTab); return; }
      if (e.target && e.target.closest && e.target.closest("[data-goto-diag]")) switchTab("diagnostics");
    });

    $("#btn-copy-local").onclick = async () => {
      const url = ($("#local-url") && $("#local-url").textContent) || "http://127.0.0.1:18096";
      const ok = await copyText(url);
      toast(ok ? "已复制本机播放地址 " + url : "复制失败，请手动选择地址复制", !ok);
    };
    $("#btn-service-toggle").onclick = () => {
      const btn = $("#btn-service-toggle");
      const action = btn.dataset.action || "start";
      if (action === "stop") {
        showConfirm("停止服务", "停止会中断当前播放并取消异常自动恢复，直到您再次启动或应用配置。确认停止？", async () => {
          closeConfirm();
          try {
            const res = await invoke("stop_service");
            if (res.store) state.store = res.store;
            toast(res.message || "已停止");
            await pollOnce();
          } catch (e) { toast("停止失败：" + e, true); }
        });
      } else {
        (async () => {
          try {
            toast("正在启动服务…");
            const res = await invoke("start_service");
            if (res.store) state.store = res.store;
            if (res.clash) state.clash = res.clash;
            if (res.ok) toast("已启动：" + (res.message || "服务运行中"));
            else toast("启动失败：" + (res.message || ""), true);
            await pollOnce();
          } catch (e) { toast("启动失败：" + e, true); }
        })();
      }
    };
    $("#btn-quit").onclick = () => {
      showConfirm("退出 EmbyBond Desktop", "退出会先停止 EmbyBond / EBCache 核心（关闭窗口本身只会收至托盘）。确认退出？", () => {
        closeConfirm();
        invoke("quit_app");
      });
    };

    // 概览：调度详情展开/收起
    $("#ov-sched-toggle").onclick = () => {
      state.schedOpen = !state.schedOpen;
      $("#ov-sched-detail").classList.toggle("hidden", !state.schedOpen);
      $("#ov-sched-toggle").textContent = state.schedOpen ? "收起详情" : "查看详情";
      $("#ov-sched-toggle").setAttribute("aria-expanded", state.schedOpen ? "true" : "false");
    };
    if (state.schedOpen) { $("#ov-sched-detail").classList.remove("hidden"); $("#ov-sched-toggle").textContent = "收起详情"; }

    // 播放记录
    $("#btn-history-refresh").onclick = () => loadPlaybackHistory(true);
    $("#btn-history-copy").onclick = async () => {
      const rec = state.history.data && state.history.data.records && state.history.data.records[0];
      if (!rec) { toast("暂无可复制的播放诊断摘要", true); return; }
      const ok = await copyText(historySummaryText(rec));
      toast(ok ? "最近一次播放诊断摘要已复制" : "复制失败，请展开记录手动复制", !ok);
    };
    $("#history-body").onclick = async (e) => {
      const copyBtn = e.target.closest("[data-history-copy-detail]");
      const row = e.target.closest("[data-history-row]");
      const idx = row ? Number(row.dataset.historyRow) : (copyBtn ? Number(copyBtn.closest("td").parentElement && copyBtn.closest("tr").dataset.historyDetail) : NaN);
      const rec = state.history.data && state.history.data.records && state.history.data.records[idx];
      if (copyBtn) {
        if (!rec) return;
        const ok = await copyText(historySummaryText(rec));
        toast(ok ? "播放诊断摘要已复制" : "复制失败", !ok);
        return;
      }
      if (!row) return;
      const key = historyRecordKey(rec, idx);
      state.history.expanded = state.history.expanded === key ? null : key;
      renderHistory();
    };

    // 诊断：日志筛选与复制
    $("#log-core-filter").onchange = renderLogs;
    $("#log-level-filter").onchange = renderLogs;
    $("#btn-logs-copy").onclick = async () => {
      const cf = $("#log-core-filter").value, lf = $("#log-level-filter").value;
      const lines = (state.logs || []).filter((l) => (cf === "all" || l.core === cf) && (lf === "all" || l.level === lf))
        .map((l) => `[${l.time ? fmtLocalTime(l.time) : "-"}] [${l.core}] [${l.level}] ${l.msg}`);
      if (!lines.length) { toast("当前筛选条件下没有可复制的日志", true); return; }
      const ok = await copyText(lines.join("\n"));
      toast(ok ? `已复制 ${lines.length} 条日志` : "复制失败", !ok);
    };

    // 弹窗
    $("#btn-modal-close").onclick = () => $("#modal-script").classList.remove("show");
    $("#btn-script-copy").onclick = async () => {
      const ok = await copyText($("#script-text").value);
      toast(ok ? "脚本已复制到剪贴板" : "复制失败，请在文本框中手动全选复制", !ok);
    };
    $("#btn-confirm-cancel").onclick = closeConfirm;
    $("#btn-confirm-ok").onclick = () => { if (state.confirmCb) state.confirmCb(); };
    $("#modal-confirm").onclick = (e) => { if (e.target.id === "modal-confirm") closeConfirm(); };

    // 设置：工作模式
    $$("#modecards .modecard").forEach((c) => {
      c.onclick = () => {
        state.errorsOverride = null;
        state.draft.mode = c.dataset.mode;
        state.localErrors = localValidate(state.draft);
        renderStaticFromDraft();
        scheduleDraftSave();
        renderErrors();
        if (state.wizard) { state.wizard.probeOk = false; state.wizard.finalOk = false; }
        if (isGuideActive()) renderWizard();
      };
    });
    $$("#conn-seg button").forEach((b) => {
      b.onclick = () => {
        state.errorsOverride = null;
        state.draft.connection_mode = b.dataset.conn;
        scheduleDraftSave();
        if (state.wizard) { state.wizard.controllerOk = false; state.wizard.probeOk = false; state.wizard.finalOk = false; }
        renderStaticFromDraft();
        renderExits();
        renderConfigChrome();
        renderErrors();
        if (isGuideActive()) renderWizard();
      };
    });
    $$("#target-seg button").forEach((b) => {
      b.onclick = () => {
        state.draft.target_mode = b.dataset.target;
        if ($("#f-target-mode")) $("#f-target-mode").value = state.draft.target_mode;
        renderStaticFromDraft();
        scheduleDraftSave();
        if (isGuideActive()) renderWizardStep3();
      };
    });
    $$("#alloc-seg button").forEach((b) => {
      b.onclick = () => {
        state.draft.allocation_mode = b.dataset.alloc;
        if ($("#f-allocation-mode")) $("#f-allocation-mode").value = state.draft.allocation_mode;
        renderStaticFromDraft();
        scheduleDraftSave();
        if (isGuideActive()) renderWizardStep3();
      };
    });
    $("#btn-toggle-p34").onclick = () => { state.showP34 = !state.showP34; renderExits(); };
    const reconfig = $("#btn-clash-reconfig");
    if (reconfig) reconfig.onclick = () => {
      const det = $("#clash-conn-details");
      if (det) det.open = !det.open;
      if (det && det.open && $("#f-controller-url")) $("#f-controller-url").focus();
    };

    // 设置：文本输入
    const bindText = (sel, fn) => {
      const el = $(sel);
      if (!el) return;
      el.addEventListener("input", () => { fn(el.value); scheduleDraftSave(); });
      el.addEventListener("change", () => { fn(el.value); scheduleDraftSave(); });
    };
    bindText("#f-emby-url", (v) => { state.draft.emby_url = v.trim(); renderEmbyHint(); });
    bindText("#f-controller-url", (v) => {
      state.draft.controller_url = v.trim();
      if (state.wizard) { state.wizard.controllerOk = false; state.wizard.probeOk = false; state.wizard.finalOk = false; }
    });
    bindText("#f-port-base", (v) => {
      const n = Number(v);
      if (n >= 1024 && n <= 65000) state.draft.listener_base_port = n;
      if (state.wizard) { state.wizard.probeOk = false; state.wizard.finalOk = false; }
      if ($("#port-hint")) $("#port-hint").textContent = `实际监听 127.0.0.1:${(n || 0) + 1} ~ ${(n || 0) + 4}`;
      renderExits();
    });
    bindText("#f-media-hosts", (v) => { state.draft.media_hosts = v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean); });
    $("#f-secret").addEventListener("input", () => {
      if (state.wizard) { state.wizard.controllerOk = false; state.wizard.probeOk = false; state.wizard.finalOk = false; }
    });
    $("#f-capacity").onchange = (e) => {
      state.draft.cache_capacity_mib = Number(e.target.value);
      if ($("#g-capacity")) $("#g-capacity").value = e.target.value;
      scheduleDraftSave();
    };
    $("#f-cache-mode").onchange = (e) => {
      state.draft.cache_mode = e.target.value;
      if ($("#g-cache-mode")) $("#g-cache-mode").value = e.target.value;
      scheduleDraftSave();
    };
    $("#f-target-mode").onchange = (e) => { state.draft.target_mode = e.target.value; renderStaticFromDraft(); scheduleDraftSave(); };
    $("#f-allocation-mode").onchange = (e) => { state.draft.allocation_mode = e.target.value; renderStaticFromDraft(); scheduleDraftSave(); };
    $("#f-autostart").onchange = (e) => { state.draft.autostart = e.target.checked; scheduleDraftSave(); };
    $("#f-secret").addEventListener("keydown", (e) => { if (e.key === "Enter") doProbe(); });

    $("#btn-fill-host").onclick = () => {
      const u = ($("#f-emby-url").value || "").trim();
      try {
        const host = new URL(u).hostname.toLowerCase();
        if (!host) throw new Error("empty");
        const cur = $("#f-media-hosts").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (!cur.includes(host)) cur.push(host);
        $("#f-media-hosts").value = cur.join("\n");
        state.draft.media_hosts = cur;
        scheduleDraftSave();
        toast("已填入登录域名 " + host + "；若实际媒体主机不同，请补充或替换");
      } catch (e) { toast("请先填写有效的 Emby 地址", true); }
    };

    const warnBox = $("#media-host-warn");
    if (warnBox) {
      warnBox.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-add-media-host]");
        if (!btn || !state.draft) return;
        const host = String(btn.dataset.addMediaHost || "").trim().toLowerCase();
        if (!host) return;
        const cur = (state.draft.media_hosts || []).map((x) => String(x || "").trim()).filter(Boolean);
        if (!mediaHostCovers(host, cur)) cur.push(host);
        state.draft.media_hosts = cur;
        const ta = $("#f-media-hosts");
        if (ta) ta.value = cur.join("\n");
        if (state.wizard) state.wizard.finalOk = false;
        scheduleDraftSave();
        await saveDraftNow();
        toast("已把 " + host + " 加入媒体主机白名单，请在确认框中点击应用");
        onApply();
      });
    }

    $("#btn-clash-probe").onclick = doProbe;
    $("#btn-clear-secret").onclick = async () => {
      try {
        await invoke("clear_secret");
        state.bootstrap.has_secret = false;
        clearSecretInputs();
        if (state.wizard) { state.wizard.controllerOk = false; state.wizard.probeOk = false; state.wizard.finalOk = false; }
        renderSecretState();
        if (isGuideActive()) renderWizard();
        toast("已清除保存的控制器密钥");
      } catch (e) { toast("清除失败：" + e, true); }
    };
    $("#btn-script-full").onclick = () => showScript("full");
    $("#btn-script-snippet").onclick = () => showScript("snippet");
    $("#btn-save-draft").onclick = async () => {
      syncDraftFromInputs();
      await saveDraftNow();
      renderApplyBar();
      toast(isDraftDirty() ? "草稿已保存（尚未生效，点击“应用并重启”才会生效）" : "草稿已保存");
    };
    $("#btn-apply").onclick = onApply;
    wireWizard();

    document.addEventListener("focusout", () => {
      setTimeout(() => {
        if (!clashRenderPending || isEditingForm() || !state.draft) return;
        clashRenderPending = false;
        renderClashDependent();
      }, 0);
    });
    window.addEventListener("hashchange", () => {
      const h = String(location.hash || "").replace("#", "");
      if (["overview", "settings", "history", "diagnostics"].includes(h)) {
        const cur = $(".tabpane.active");
        if (cur && cur.id !== "pane-" + h) switchTab(h);
      }
    });

    if (T && T.event && T.event.listen) {
      T.event.listen("core-state", (ev) => {
        if (state.status && ev && ev.payload) {
          state.status.core = ev.payload;
          renderDash();
        }
      });
    }
  }

  // ------------------------------------------------------------------ boot
  window.addEventListener("DOMContentLoaded", async () => {
    wire();
    try {
      await loadBootstrap();
    } catch (e) {
      document.body.insertAdjacentHTML("afterbegin", `<div class="banner err" style="margin:20px;">初始化失败：${esc(e)}</div>`);
    }
    startPolling();
  });
})();