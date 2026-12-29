// ============================================================
// EmbyBond Desktop — Clash Verge Rev 扩展脚本（v1）
// 生成参数：监听起始端口 17890（实际监听 127.0.0.1:17891 ~ 17894）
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

function addEmbyBond(config) {
  const PREFIX_GROUP = "EmbyBond-P";
  const PREFIX_IN = "EmbyBond-In";
  const BASE_PORT = 17890;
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

// 新脚本（或空白脚本）入口：不要与已有脚本重复定义 main。
function main(config) {
  return addEmbyBond(config);
}
