import json, os, socket, subprocess, sys, tempfile, threading, time, http.client, shutil
app = sys.argv[1]
work = tempfile.mkdtemp(prefix="embybond-desktop-smoke-")
os.makedirs(os.path.join(work, "EmbyBondDesktop"), exist_ok=True)
# 两个 dummy socks 端口（仅 TCP 监听，用于通过可达性预检）
servers = []
for port in (18791, 18792):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", port)); s.listen(8); servers.append(s)
def accept_loop(s):
    while True:
        try:
            c, _ = s.accept(); c.close()
        except OSError:
            break
for s in servers: threading.Thread(target=accept_loop, args=(s,), daemon=True).start()

settings = {
  "version": 1,
  "applied": {
    "emby_url": "https://emby.example.com:8920", "mode": "aggregate_cache", "connection_mode": "manual",
    "exits": [
      {"slot": 1, "enabled": True, "node": "", "manual_socks": "127.0.0.1:18791"},
      {"slot": 2, "enabled": True, "node": "", "manual_socks": "127.0.0.1:18792"},
      {"slot": 3, "enabled": False, "node": "", "manual_socks": ""},
      {"slot": 4, "enabled": False, "node": "", "manual_socks": ""}
    ],
    "cache_capacity_mib": 256, "cache_mode": "hybrid", "media_hosts": ["emby.example.com"], "target_mode": "balanced",
    "allocation_mode": "supplement", "controller_url": "http://127.0.0.1:9097", "listener_base_port": 17890, "autostart": False
  },
  "draft": None
}
sp = os.path.join(work, "EmbyBondDesktop", "settings.json")
json.dump(settings, open(sp, "w", encoding="utf-8"), ensure_ascii=False)
env = dict(os.environ); env["LOCALAPPDATA"] = work
ok = fail = 0
def chk(c, m):
    global ok, fail
    if c: ok += 1; print("PASS " + m)
    else: fail += 1; print("FAIL " + m)
def get(port, path):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=2); c.request("GET", path); r = c.getresponse(); b = r.read(); c.close(); return r.status, b
proc = subprocess.Popen([app], env=env, cwd=os.path.dirname(app), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
bond_ok = cache_ok = False; t0 = time.time()
while time.time() - t0 < 25:
    try:
        if not bond_ok and get(18098, "/__embybond/healthz")[0] == 200: bond_ok = True
    except Exception: pass
    try:
        if not cache_ok and get(18096, "/__ebcache/healthz")[0] == 200: cache_ok = True
    except Exception: pass
    if bond_ok and cache_ok: break
    if proc.poll() is not None: break
    time.sleep(0.25)
print("  app alive=%s bond=%s cache=%s elapsed=%.1fs" % (proc.poll() is None, bond_ok, cache_ok, time.time() - t0))
chk(proc.poll() is None, "桌面程序启动后保持运行")
chk(bond_ok, "自动恢复：EmbyBond 核心启动并通过 healthz (18098)")
chk(cache_ok, "自动恢复：EBCache 核心启动并通过 healthz (18096)")
if bond_ok:
    st, b = get(18098, "/__embybond/status"); js = json.loads(b)
    socks = [e.get("socks") for e in js.get("exits", [])]
    chk(socks == ["127.0.0.1:18791", "127.0.0.1:18792"], f"EmbyBond 使用已应用配置的两条手动线路 {socks}")
if cache_ok:
    st, b = get(18096, "/__ebcache/status"); js = json.loads(b)
    chk("tempBudgetBytes" in js and js.get("tempBudgetBytes", 0) > 0, f"EBCache 状态含桌面诊断字段 tempBudgetBytes={js.get('tempBudgetBytes')} cacheState={js.get('cacheState')}")
d = os.path.join(work, "EmbyBondDesktop")
chk(os.path.isfile(os.path.join(d, "runtime", "embybond.json")), "runtime/embybond.json 已生成")
chk(os.path.isfile(os.path.join(d, "runtime", "ebcache.json")), "runtime/ebcache.json 已生成")
chk(os.path.isdir(os.path.join(d, "cache", "temp")), "cache/temp 目录存在")
logs = os.listdir(os.path.join(d, "logs")) if os.path.isdir(os.path.join(d, "logs")) else []
chk(len(logs) >= 2, f"logs 目录有核心日志 {logs}")
if os.path.isfile(os.path.join(d, "runtime", "embybond.json")):
    bj = json.load(open(os.path.join(d, "runtime", "embybond.json"), encoding="utf-8"))
    print("  runtime bond: listen=%s exits=%s media_hosts=%s aggregate=%s" % (bj.get("listen"), [e.get("socks") for e in bj.get("exits", [])], bj.get("media_hosts"), bj.get("aggregate")))
if os.path.isfile(os.path.join(d, "runtime", "ebcache.json")):
    cj = json.load(open(os.path.join(d, "runtime", "ebcache.json"), encoding="utf-8"))
    print("  runtime cache: listen=%s upstream=%s mode=%s cap=%s" % (cj.get("listen"), cj.get("upstream"), cj.get("cache", {}).get("mode"), cj.get("cache", {}).get("capacity_mib")))

# 模拟桌面程序崩溃：强杀父进程，子核心应被 Job Object 一并清理
proc.kill(); proc.wait(timeout=5)
time.sleep(2.0)
still_bond = still_cache = False
for p in (18098, 18096):
    try:
        s = socket.create_connection(("127.0.0.1", p), timeout=0.5); s.close()
        if p == 18098: still_bond = True
        else: still_cache = True
    except Exception: pass
chk(not still_bond, "强杀桌面进程后 EmbyBond 端口 18098 已关闭（Job Object 生效）")
chk(not still_cache, "强杀桌面进程后 EBCache 端口 18096 已关闭（Job Object 生效）")
# 进程列表检查
tl = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True, encoding="gbk", errors="replace").stdout
leftover = [l for l in tl.splitlines() if ("embybond" in l.lower() or "ebcache" in l.lower()) and "smoke" not in l.lower()]
print("  tasklist 残留行:", leftover[:5])
chk(len(leftover) == 0, "无残留 embybond/ebcache 子进程")
for s in servers: s.close()
print("  data dir:", d)
print("SUMMARY pass=%d fail=%d" % (ok, fail))
sys.exit(1 if fail else 0)
