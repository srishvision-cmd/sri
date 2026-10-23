"""Stall diagnostics: logs event-loop lag, container CPU throttling and memory so a hang leaves evidence in the logs.

Read-only and best-effort: every failure is swallowed, nothing here can change how a request is handled.
"""

import asyncio
import logging
import os
import time

logger = logging.getLogger("stall_watch")

LAG_WARN_S = float(os.environ.get("STALL_LAG_WARN_S") or 1.0)  # event loop late by this much = stall
HEARTBEAT_S = 300  # one status line every 5 minutes
SLOW_REQUEST_S = float(os.environ.get("SLOW_REQUEST_WARN_S") or 3.0)


def _read(path: str):
    try:
        with open(path) as f:
            return f.read()
    except Exception:
        return None


def _int(text):
    try:
        return int(str(text).strip())
    except Exception:
        return None


def snapshot() -> dict:
    """Container CPU throttling + memory (cgroup v2, then v1) and process RSS/threads."""
    out: dict = {}
    cpu = _read("/sys/fs/cgroup/cpu.stat") or _read("/sys/fs/cgroup/cpu/cpu.stat")
    if cpu:
        kv = {p[0]: p[1] for p in (line.split() for line in cpu.splitlines()) if len(p) >= 2}
        out["throttled_periods"] = _int(kv.get("nr_throttled"))
        out["periods"] = _int(kv.get("nr_periods"))
        if "throttled_usec" in kv:
            out["throttled_s"] = round((_int(kv["throttled_usec"]) or 0) / 1e6, 1)
        elif "throttled_time" in kv:
            out["throttled_s"] = round((_int(kv["throttled_time"]) or 0) / 1e9, 1)
    used = _int(_read("/sys/fs/cgroup/memory.current") or _read("/sys/fs/cgroup/memory/memory.usage_in_bytes"))
    limit = _int(_read("/sys/fs/cgroup/memory.max") or _read("/sys/fs/cgroup/memory/memory.limit_in_bytes"))
    if used is not None:
        out["mem_mb"] = used // (1024 * 1024)
    if limit is not None and limit < 1 << 50:
        out["mem_limit_mb"] = limit // (1024 * 1024)
    status = _read("/proc/self/status") or ""
    for line in status.splitlines():
        if line.startswith("VmRSS:"):
            out["rss_mb"] = (_int(line.split()[1]) or 0) // 1024
    try:
        out["threads"] = len(os.listdir("/proc/self/task"))
    except Exception:
        pass
    try:
        from routers.policies import _running

        out["ocr_running"] = len(_running)
    except Exception:
        pass
    return out


def _delta(prev: dict, now: dict) -> str:
    parts = []
    for k in ("throttled_periods", "periods", "throttled_s"):
        if prev.get(k) is not None and now.get(k) is not None:
            parts.append(f"{k}+{round(now[k] - prev[k], 1)}")
    return " ".join(parts)


async def run() -> None:
    """Background task for the life of the process; never raises."""
    logger.info("stall_watch started (lag warn %.1fs, slow request %.1fs) %s", LAG_WARN_S, SLOW_REQUEST_S, snapshot())
    prev = snapshot()
    last_warn = 0.0
    last_beat = time.monotonic()
    while True:
        try:
            t0 = time.monotonic()
            await asyncio.sleep(1)
            now = time.monotonic()
            lag = now - t0 - 1
            if lag >= LAG_WARN_S and now - last_warn >= 10:
                last_warn = now
                snap = snapshot()
                logger.warning("STALL event loop late by %.1fs | %s | since last check: %s", lag, snap, _delta(prev, snap))
                prev = snap
            elif now - last_beat >= HEARTBEAT_S:
                last_beat = now
                snap = snapshot()
                logger.info("stall_watch ok | %s | since last check: %s", snap, _delta(prev, snap))
                prev = snap
        except asyncio.CancelledError:
            raise
        except Exception:
            await asyncio.sleep(5)
