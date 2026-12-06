"""Fixed-window rate limits in Redis (spec §8). Falls back to process memory when Redis is unreachable
(tests and single-process dev); the defence stack always has Redis."""
from __future__ import annotations

import threading
import time

from fastapi import HTTPException

from app.config import settings

_lock = threading.Lock()
_memory: dict[str, tuple[int, float]] = {}
_redis = None


def _client():
    global _redis
    if _redis is None:
        try:
            import redis

            _redis = redis.Redis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3)
            _redis.ping()
        except Exception:  # noqa: BLE001
            _redis = False
    return _redis or None


def hit(key: str, limit: int, window_s: int) -> int:
    """Count one request; return the count in the current window."""
    bucket = int(time.time() // window_s)
    full = f"rl:{key}:{bucket}"
    r = _client()
    if r is not None:
        try:
            pipe = r.pipeline()
            pipe.incr(full)
            pipe.expire(full, window_s + 1)
            return int(pipe.execute()[0])
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        count, exp = _memory.get(full, (0, time.time() + window_s))
        count += 1
        _memory[full] = (count, exp)
        for k in [k for k, (_, e) in _memory.items() if e < time.time()]:
            _memory.pop(k, None)
        return count


def enforce(key: str, limit: int, window_s: int, message: str = "Too many requests. Please wait a minute.") -> None:
    if hit(key, limit, window_s) > limit:
        raise HTTPException(status_code=429, detail=message)


# ---------- failure counters (AUDIT L2, M3) ----------
# Unlike `enforce`, these count only failed attempts, so a person who signs in correctly never uses up a limit, and a
# success clears the counter for that exact source.

def count(key: str, window_s: int) -> int:
    """Failures recorded for `key` in the current window (0 when none)."""
    full = f"rl:{key}:{int(time.time() // window_s)}"
    r = _client()
    if r is not None:
        try:
            return int(r.get(full) or 0)
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        got = _memory.get(full)
        return got[0] if got and got[1] >= time.time() else 0


def blocked(keys: dict[str, int], window_s: int) -> bool:
    """True when any key already reached its limit of failures."""
    return any(count(k, window_s) >= limit for k, limit in keys.items())


def fail(keys: dict[str, int], window_s: int) -> None:
    for k, limit in keys.items():
        hit(k, limit, window_s)


def clear(key: str, window_s: int) -> None:
    full = f"rl:{key}:{int(time.time() // window_s)}"
    r = _client()
    if r is not None:
        try:
            r.delete(full)
            return
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        _memory.pop(full, None)


# ---------- one-time markers (AUDIT L5) ----------

_once: dict[str, float] = {}


def first_use(key: str, ttl_s: int) -> bool:
    """Atomically mark `key` as used. True the first time, False on every later call within `ttl_s`."""
    r = _client()
    if r is not None:
        try:
            return bool(r.set(f"once:{key}", "1", nx=True, ex=ttl_s))
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        now = time.time()
        for k in [k for k, exp in _once.items() if exp < now]:
            _once.pop(k, None)
        if key in _once:
            return False
        _once[key] = now + ttl_s
        return True


# ---------- concurrent slots (AUDIT L6) ----------

_slots: dict[str, tuple[int, float]] = {}


def acquire_slot(key: str, limit: int, ttl_s: int) -> bool:
    """Take one of `limit` slots (for example open live streams). The counter expires after `ttl_s`, so a crashed
    process cannot leak slots for ever. Pair every True with release_slot."""
    r = _client()
    if r is not None:
        try:
            pipe = r.pipeline()
            pipe.incr(f"slot:{key}")
            pipe.expire(f"slot:{key}", ttl_s)
            n = int(pipe.execute()[0])
            if n > limit:
                r.decr(f"slot:{key}")
                return False
            return True
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        n, exp = _slots.get(key, (0, 0.0))
        if exp < time.time():
            n = 0
        if n >= limit:
            return False
        _slots[key] = (n + 1, time.time() + ttl_s)
        return True


def release_slot(key: str) -> None:
    r = _client()
    if r is not None:
        try:
            if int(r.decr(f"slot:{key}")) < 0:
                r.delete(f"slot:{key}")
            return
        except Exception:  # noqa: BLE001
            pass
    with _lock:
        n, exp = _slots.get(key, (0, 0.0))
        if n <= 1:
            _slots.pop(key, None)
        else:
            _slots[key] = (n - 1, exp)


def reset_memory() -> None:
    with _lock:
        _memory.clear()
        _once.clear()
        _slots.clear()
