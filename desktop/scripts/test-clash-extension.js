const fs = require("fs");
const vm = require("vm");
const code = fs.readFileSync(process.argv[2], "utf8");
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(code, ctx);
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("PASS " + msg); } else { fail++; console.log("FAIL " + msg); } }
function base() { return { "mixed-port": 7890, dns: { enable: true }, proxies: [{ name: "A", type: "ss" }, { name: "B", type: "vmess" }], "proxy-groups": [{ name: "PROXY", type: "select", proxies: ["A"] }], rules: ["MATCH,PROXY"] }; }
let c = ctx.main(base());
ok(c["proxy-groups"].length === 5, "adds 4 groups keeps existing");
ok(c.listeners.length === 4, "adds 4 listeners");
ok(c.listeners[0].port === 17891 && c.listeners[3].port === 17894, "ports 17891-17894");
ok(c.listeners.every(l => l.type === "socks" && l.listen === "127.0.0.1" && l.udp === false), "socks local only udp false");
ok(c["proxy-groups"][1].name === "EmbyBond-P1" && c["proxy-groups"][1].proxies[0] === "REJECT" && c["proxy-groups"][1].proxies.includes("A") && c["proxy-groups"][1].proxies.includes("B"), "group content");
ok(c["mixed-port"] === 7890 && c.dns.enable === true, "keeps other config");
let c2 = ctx.main(JSON.parse(JSON.stringify(c)));
ok(c2["proxy-groups"].length === 5 && c2.listeners.length === 4, "idempotent re-apply");
let p = base(); p["proxy-providers"] = { sub1: { type: "http" } };
let cp = ctx.main(p);
ok(cp["proxy-groups"][1].use && cp["proxy-groups"][1].use.includes("sub1"), "provider use added");
let empty = { proxies: [] };
let ce = ctx.main(empty);
ok(ce["proxy-groups"][0].proxies.length === 1 && ce["proxy-groups"][0].proxies[0] === "REJECT", "empty proxies -> REJECT only");
let conflict = base(); conflict.listeners = [{ name: "Other", type: "socks", listen: "127.0.0.1", port: 17892, proxy: "PROXY" }];
let threw = false; try { ctx.main(conflict); } catch (e) { threw = true; }
ok(threw, "port conflict throws");
let conflict2 = base(); conflict2.listeners = [{ name: "EmbyBond-In1", type: "http", listen: "127.0.0.1", port: 20000, proxy: "PROXY" }];
threw = false; try { ctx.main(conflict2); } catch (e) { threw = true; }
ok(threw, "name conflict throws");
let conflict3 = base(); conflict3["proxy-groups"].push({ name: "EmbyBond-P2", type: "select", proxies: ["A"] });
threw = false; try { ctx.main(conflict3); } catch (e) { threw = true; }
ok(threw, "group name conflict throws");
let conflict4 = base(); conflict4.port = 17891;
threw = false; try { ctx.main(conflict4); } catch (e) { threw = true; }
ok(threw, "top-level port conflict throws");
console.log("SUMMARY pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
