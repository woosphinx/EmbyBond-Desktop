#!/usr/bin/env python3
"""EBCache 核心冒烟测试（本地 fixture 源站，无需真实 Emby）。

验证点：
  1. stdin 写入 "stop" 后优雅退出（退出码 0），临时缓存文件被清理；
  2. /__ebcache/healthz 与 /__ebcache/status 可用，并返回桌面端使用的
     tempFileLogicalBytes / hotCacheBytes / tempDirUsedBytes / tempBudgetBytes 字段；
  3. 播放 Range 请求经缓存，预读推进 contiguousForwardBytes / cacheUsedBytes，
     第二次请求命中缓存（cacheHitBytes 增加，源站请求数不增加）；
  4. 临时目录存在不可删除的残留文件（只读属性模拟被占用）时，超出预算的诊断
     （lastError 含“预算”）、不阻塞播放（透传返回正确字节）、计时/统计字段透出。

用法：
  python scripts/test-ebcache-fixture.py --exe src-tauri/binaries/ebcache-x86_64-pc-windows-gnu.exe
"""
import argparse
import http.client
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SIZE = 24 * 1024 * 1024
PAYLOAD = bytes((i * 131 + (i >> 8) * 17 + 7) & 0xFF for i in range(65536)) * (SIZE // 65536)
ORIGIN_HITS = []
ORIGIN_LOCK = threading.Lock()


class FixtureHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _serve(self, head_only=False):
        with ORIGIN_LOCK:
            ORIGIN_HITS.append((self.path, self.headers.get("Range")))
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            a, b = rng[6:].split("-", 1)
            start = int(a) if a else 0
            end = int(b) if b else SIZE - 1
            end = min(end, SIZE - 1)
            if start >= SIZE or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{SIZE}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = PAYLOAD[start:end + 1]
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{SIZE}")
        else:
            body = PAYLOAD
            self.send_response(200)
        self.send_header("Content-Type", "video/x-matroska")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def do_GET(self):
        self._serve(False)

    def do_HEAD(self):
        self._serve(True)


def http_get(port, path, headers=None, timeout=10):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        c.request("GET", path, headers=headers or {})
        r = c.getresponse()
        data = r.read()
        return r.status, dict(r.getheaders()), data
    finally:
        c.close()


def get_status(port):
    st, _, data = http_get(port, "/__ebcache/status")
    return json.loads(data.decode("utf-8"))


def wait_health(port, timeout=8):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            st, _, _ = http_get(port, "/__ebcache/healthz", timeout=1)
            if st == 200:
                return True
        except Exception:
            time.sleep(0.1)
    return False


def stop_core(proc, timeout=8):
    try:
        proc.stdin.write(b"stop\n")
        proc.stdin.flush()
    except Exception as e:
        print("  (stdin write failed)", e)
    try:
        proc.stdin.close()
    except Exception:
        pass
    t0 = time.time()
    while time.time() - t0 < timeout:
        rc = proc.poll()
        if rc is not None:
            return rc, time.time() - t0
        time.sleep(0.05)
    return None, time.time() - t0


def make_locked_residual(path, size):
    """创建一个指定大小的文件，并以“不共享删除”的句柄持有，模拟被其他进程占用而无法删除的残留。"""
    import ctypes
    from ctypes import wintypes
    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    SHARE_READ_WRITE = 0x00000001 | 0x00000002  # 不含 FILE_SHARE_DELETE(0x4)
    CREATE_ALWAYS = 2
    FILE_ATTRIBUTE_NORMAL = 0x80
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateFileW.restype = wintypes.HANDLE
    k32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    h = k32.CreateFileW(path, GENERIC_READ | GENERIC_WRITE, SHARE_READ_WRITE, None, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, None)
    if h == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    k32.SetFilePointerEx.argtypes = [wintypes.HANDLE, ctypes.c_longlong, ctypes.POINTER(ctypes.c_longlong), wintypes.DWORD]
    k32.SetEndOfFile.argtypes = [wintypes.HANDLE]
    k32.SetFilePointerEx(h, size, None, 0)
    k32.SetEndOfFile(h)
    k32.FlushFileBuffers(h)
    return h


def close_locked_residual(h):
    import ctypes
    from ctypes import wintypes
    ctypes.WinDLL("kernel32").CloseHandle(wintypes.HANDLE(h))


def make_config(port, upstream_port, temp_dir, capacity_mib):
    return {
        "listen": f"127.0.0.1:{port}",
        "upstream": f"http://127.0.0.1:{upstream_port}",
        "cache": {"capacity_mib": capacity_mib, "mode": "hybrid", "temp_dir": temp_dir,
                  "block_kib": 1024, "backward_mib": 16, "hot_mib": 16},
        "prefetch": {"high_watermark": 0.95, "low_watermark": 0.75, "chunk_kib": 64,
                     "pause_timeout_sec": 20, "no_data_timeout_sec": 3},
        "session": {"max_sessions": 1, "idle_timeout_sec": 600, "stop_grace_sec": 15, "small_probe_kib": 1024},
        "tls": {"insecure_skip_verify": False},
        "allowed_redirect_hosts": [],
        "log_level": "info",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", required=True)
    ap.add_argument("--port", type=int, default=18096)
    ap.add_argument("--origin-port", type=int, default=18199)
    args = ap.parse_args()

    ok_count = 0
    fail_count = 0

    def ok(cond, msg):
        nonlocal ok_count, fail_count
        if cond:
            ok_count += 1
            print("PASS " + msg)
        else:
            fail_count += 1
            print("FAIL " + msg)
        return cond

    origin = ThreadingHTTPServer(("127.0.0.1", args.origin_port), FixtureHandler)
    threading.Thread(target=origin.serve_forever, daemon=True).start()
    work = tempfile.mkdtemp(prefix="ebcache-smoke-")
    log_path = os.path.join(work, "ebcache.log")
    logf = open(log_path, "wb")

    try:
        # ---------- 场景 A：正常预读 + 缓存命中 + 优雅停止 ----------
        print("== 场景 A：缓存/预读 + stdin 优雅停止 ==")
        tmp_a = os.path.join(work, "tmpA")
        os.makedirs(tmp_a, exist_ok=True)
        cfg_a = os.path.join(work, "A.json")
        with open(cfg_a, "w", encoding="utf-8") as f:
            json.dump(make_config(args.port, args.origin_port, tmp_a, 64), f)
        p = subprocess.Popen([args.exe, "-config", cfg_a], stdin=subprocess.PIPE, stdout=logf, stderr=logf)
        ok(wait_health(args.port), "healthz 可访问")
        s0 = get_status(args.port)
        for key in ("tempFileLogicalBytes", "hotCacheBytes", "tempDirUsedBytes", "tempBudgetBytes", "cacheState"):
            ok(key in s0, f"status 含字段 {key}") if key in ("tempFileLogicalBytes", "hotCacheBytes", "tempDirUsedBytes", "tempBudgetBytes") else None
        print("  初始 cacheState=%s budget=%s" % (s0.get("cacheState"), s0.get("tempBudgetBytes")))
        ok(s0.get("tempBudgetBytes") == (64 + 1) * 1024 * 1024, "tempBudgetBytes = 容量 64MiB + 1 个块 1MiB")

        with ORIGIN_LOCK:
            ORIGIN_HITS.clear()
        st, hdr, data = http_get(args.port, "/video.mkv", {"Range": "bytes=0-262143"})
        ok(st == 206 and data == PAYLOAD[:262144], "首段 Range 0-262143 返回 206 且字节一致")
        # 等待预读推进
        deadline = time.time() + 6
        s1 = s0
        while time.time() < deadline:
            s1 = get_status(args.port)
            if s1.get("contiguousForwardBytes", 0) >= 4 * 1024 * 1024:
                break
            time.sleep(0.2)
        print("  预读后: contiguousForward=%s cacheUsed=%s cacheState=%s hits=%d" % (
            s1.get("contiguousForwardBytes"), s1.get("cacheUsedBytes"), s1.get("cacheState"), len(ORIGIN_HITS)))
        ok(s1.get("contiguousForwardBytes", 0) >= 2 * 1024 * 1024, "预读推进 contiguousForwardBytes >= 2MiB")
        ok(s1.get("tempFileLogicalBytes", 0) > 0, "tempFileLogicalBytes > 0（临时文件逻辑大小透出）")
        ok(s1.get("tempDirUsedBytes", 0) > 0, "tempDirUsedBytes > 0")
        ok(s1.get("cacheUsedBytes", 0) > 0, "cacheUsedBytes > 0")
        hits_before = len(ORIGIN_HITS)
        hit_bytes_before = s1.get("cacheHitBytes", 0) or 0
        # 读取已预读进缓存的 1MiB..1.25MiB 区域
        st2, _, data2 = http_get(args.port, "/video.mkv", {"Range": "bytes=1048576-1310719"})
        ok(st2 == 206 and data2 == PAYLOAD[1048576:1310720], "缓存区段 Range 1MiB-1.25MiB 字节一致")
        s2 = get_status(args.port)
        print("  命中后: cacheHitBytes=%s(前 %s) originHits=%d(前 %d) continuousHits=%s" % (
            s2.get("cacheHitBytes"), hit_bytes_before, len(ORIGIN_HITS), hits_before, s2.get("continuousCacheHits", s2.get("cacheHitRequests"))))
        ok((s2.get("cacheHitBytes", 0) or 0) > hit_bytes_before, "第二次请求命中缓存 cacheHitBytes 增加")
        ok(len(ORIGIN_HITS) == hits_before, "命中缓存时源站请求数不增加")
        temp_files_during = [n for n in os.listdir(tmp_a) if n.startswith("ebcache-") and n.endswith(".dat")]
        ok(len(temp_files_during) >= 1, "混合模式下临时缓存文件存在")
        rc, dt = stop_core(p)
        ok(rc == 0, f"stdin 写入 stop 后退出码为 0（rc={rc}, {dt:.2f}s）")
        time.sleep(0.3)
        left = [n for n in os.listdir(tmp_a) if n.startswith("ebcache-") and n.endswith(".dat")]
        ok(len(left) == 0, f"优雅退出后临时缓存文件已清理（剩余 {left}）")

        # ---------- 场景 B：残留超预算 -> 安全透传 + 诊断 ----------
        print("== 场景 B：残留文件超预算 ==")
        tmp_b = os.path.join(work, "tmpB")
        os.makedirs(tmp_b, exist_ok=True)
        residual = os.path.join(tmp_b, "ebcache-stale-0001.dat")
        lock_handle = make_locked_residual(residual, 70 * 1024 * 1024)  # 70MiB > 预算 65MiB，独占占用模拟无法删除
        cfg_b = os.path.join(work, "B.json")
        with open(cfg_b, "w", encoding="utf-8") as f:
            json.dump(make_config(args.port, args.origin_port, tmp_b, 64), f)
        with ORIGIN_LOCK:
            ORIGIN_HITS.clear()
        p2 = subprocess.Popen([args.exe, "-config", cfg_b], stdin=subprocess.PIPE, stdout=logf, stderr=logf)
        ok(wait_health(args.port), "场景 B healthz 可访问")
        st3, _, data3 = http_get(args.port, "/video.mkv", {"Range": "bytes=0-262143"})
        ok(st3 == 206 and data3 == PAYLOAD[:262144], "超预算时请求仍被透传且字节一致")
        time.sleep(1.5)
        s3 = get_status(args.port)
        print("  B: cacheState=%s reason=%s lastError=%s tmpUsed=%s tmpLogical=%s budget=%s" % (
            s3.get("cacheState"), s3.get("cacheStateReason"), s3.get("lastError"),
            s3.get("tempDirUsedBytes"), s3.get("tempFileLogicalBytes"), s3.get("tempBudgetBytes")))
        ok((s3.get("tempDirUsedBytes", 0) or 0) >= 70 * 1024 * 1024, "tempDirUsedBytes 统计到残留文件（>=70MiB）")
        ok((s3.get("lastError") or "") != "" and ("预算" in (s3.get("lastError") or "") or "budget" in (s3.get("lastError") or "").lower()), "lastError 给出预算不足诊断")
        ok((s3.get("tempFileLogicalBytes", 0) or 0) == 0, "未创建新的缓存临时文件（tempFileLogicalBytes=0）")
        ok((s3.get("cacheState") or "") in ("not_using_cache", "upstream_error_using_cache", "waiting_playback", "building"), f"cacheState 合理（{s3.get('cacheState')}）")
        rc2, dt2 = stop_core(p2)
        ok(rc2 == 0, f"场景 B 优雅退出（rc={rc2}, {dt2:.2f}s）")
        close_locked_residual(lock_handle)
        try:
            os.remove(residual)
        except OSError:
            pass

        # ---------- 场景 C：stdin 关闭(EOF) 也能优雅退出 ----------
        print("== 场景 C：stdin EOF 优雅停止 ==")
        tmp_c = os.path.join(work, "tmpC")
        os.makedirs(tmp_c, exist_ok=True)
        cfg_c = os.path.join(work, "C.json")
        with open(cfg_c, "w", encoding="utf-8") as f:
            json.dump(make_config(args.port, args.origin_port, tmp_c, 64), f)
        p3 = subprocess.Popen([args.exe, "-config", cfg_c], stdin=subprocess.PIPE, stdout=logf, stderr=logf)
        ok(wait_health(args.port), "场景 C healthz 可访问")
        p3.stdin.close()
        t0 = time.time()
        rc3 = p3.wait(timeout=8) if True else None
        ok(rc3 == 0, f"关闭 stdin 后优雅退出（rc={rc3}, {time.time() - t0:.2f}s）")
    finally:
        try:
            origin.shutdown()
        except Exception:
            pass
        logf.close()
        print("--- ebcache.log 末尾 ---")
        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                lines = f.read().splitlines()
            print("\n".join(lines[-12:]))
        except Exception:
            pass
        shutil.rmtree(work, ignore_errors=True)

    print(f"SUMMARY pass={ok_count} fail={fail_count}")
    sys.exit(1 if fail_count else 0)


if __name__ == "__main__":
    main()