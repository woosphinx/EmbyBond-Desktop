import json, os, subprocess, sys, tempfile, time, http.client
exe = sys.argv[1]
work = tempfile.mkdtemp(prefix="bond-smoke-")
cfg = {
  "listen": "127.0.0.1:18098", "origin": "https://emby.example.com:8920", "api_exit": "127.0.0.1:17891",
  "exits": [{"name":"P1","id":"EmbyBond-P1","socks":"127.0.0.1:17891"},{"name":"P2","id":"EmbyBond-P2","socks":"127.0.0.1:17892"}],
  "media_hosts": ["emby.example.com"], "media_redirect_hosts": [], "mode": "smart", "target_mode": "balanced", "allocation_mode": "supplement",
  "aggregate": True, "entity_validation": "strict", "fallback_bitrate_mbps": 80, "chunk_size_kb": 512, "window_mb": 8,
  "exit_concurrency": 4, "chunk_timeout_sec": 30, "probe_timeout_sec": 25, "mapping_ttl_sec": 10800, "max_mappings": 512,
  "global_buffer_mb": 12, "max_active_sessions": 2, "log_level": "warn", "stats_file": os.path.join(work, "traffic.json")
}
p = os.path.join(work, "bond.json")
json.dump(cfg, open(p, "w", encoding="utf-8"))
ok = fail = 0
def chk(c, m):
    global ok, fail
    if c: ok += 1; print("PASS " + m)
    else: fail += 1; print("FAIL " + m)
r = subprocess.run([exe, "-version"], capture_output=True, text=True); chk(r.returncode == 0 and "embybond-desktop" in r.stdout, "版本输出: " + r.stdout.strip())
r = subprocess.run([exe, "-config", p, "-check"], capture_output=True, text=True); chk(r.returncode == 0 and "config ok" in r.stdout, "-check: " + r.stdout.strip() + r.stderr.strip())
log = open(os.path.join(work, "bond.log"), "wb")
proc = subprocess.Popen([exe, "-config", p], stdin=subprocess.PIPE, stdout=log, stderr=log)
def get(path):
    c = http.client.HTTPConnection("127.0.0.1", 18098, timeout=2); c.request("GET", path); r = c.getresponse(); b = r.read(); c.close(); return r.status, b
healthy = False; t0 = time.time()
while time.time() - t0 < 8:
    try:
        if get("/__embybond/healthz")[0] == 200: healthy = True; break
    except Exception: time.sleep(0.1)
chk(healthy, "healthz 可访问 (18098)")
st, b = get("/__embybond/status"); js = json.loads(b)
print("  status keys:", sorted(js.keys())[:14], "...")
chk("exits" in js and len(js["exits"]) == 2 and js["exits"][0]["name"] == "P1" and js["exits"][0]["socks"] == "127.0.0.1:17891", "status 返回两条出口 P1/P2 且含 socks")
chk("traffic" in js and "active_sessions" in js and "recent_events" in js, "status 含 traffic/active_sessions/recent_events")
# 非 Emby 路径在无出口时：请求应失败但不崩溃
try:
    st2, _ = get("/emby/System/Info/Public"); chk(st2 in (200, 502, 503), f"经无出口代理请求返回 HTTP {st2} 而非崩溃")
except Exception as e:
    chk(True, "经无出口代理请求被拒绝/断开（服务保持运行）: " + type(e).__name__)
chk(proc.poll() is None, "请求后进程仍存活")
proc.stdin.write(b"stop\n"); proc.stdin.flush()
t0 = time.time(); rc = proc.wait(timeout=8); dt = time.time() - t0
chk(rc == 0, f"stdin stop 优雅退出 rc={rc} ({dt:.2f}s)")
log.close()
print("--- bond.log ---"); print(open(os.path.join(work, "bond.log"), encoding="utf-8", errors="replace").read()[-800:])
print(f"SUMMARY pass={ok} fail={fail}")
sys.exit(1 if fail else 0)

