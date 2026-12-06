"""Regression tests for the second security pass in docs/AUDIT.md (7 Dec 2026, findings N1–N7).

Each test was written first and failed against the working tree that already had the first audit's fixes; then the
root cause was fixed. Deployment-file checks for the same pass are in tests/infra/test_deploy_files.py.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

import pytest

from app.core.params import get_params
from tests.api.conftest import Citizen, otp_code
from tests.api.test_audit import _parallel, _twin


def _reset_code(client, phone: str, ip: str) -> str:
    r = client.post("/api/auth/otp/request", headers={"X-Real-IP": ip}, json={"phone": phone, "purpose": "reset"})
    assert r.status_code == 200, r.text
    return otp_code(r, phone, "reset")


def _verify(client, phone: str, code: str, ip: str):
    return client.post("/api/auth/otp/verify", headers={"X-Real-IP": ip},
                       json={"phone": phone, "purpose": "reset", "code": code})


# ---------------- N1: OTP guessing across many codes ----------------

def test_n1_wrong_codes_are_capped_per_phone_across_new_codes(client, ward):
    """Each code allows 5 tries, but asking for a new code (from a new IP each time) used to give 5 more, so a
    stranger could make ~7,000 guesses a day at someone's password-reset code."""
    v = Citizen(client, "+8801711111111", ward)
    wrong = 0
    for n in range(6):
        ip = f"10.9.{n}.1"                                               # a new IP each round: per-IP limits don't help
        real = _reset_code(client, v.phone, ip)
        for k in range(5):
            guess = f"{(int(real) + 1 + k) % 1_000_000:06d}"
            if _verify(client, v.phone, guess, ip).status_code == 400:
                wrong += 1
    assert wrong <= get_params().auth.otp_fail_per_phone
    real = _reset_code(client, v.phone, "10.9.99.1")
    assert _verify(client, v.phone, real, "10.9.99.1").status_code == 429  # locked: even the right code waits


def test_n1_the_owner_is_not_affected_by_a_few_typos(client, ward):
    v = Citizen(client, "+8801711111111", ward)
    real = _reset_code(client, v.phone, "10.0.0.1")
    assert _verify(client, v.phone, f"{(int(real) + 1) % 1_000_000:06d}", "10.0.0.1").status_code == 400
    assert _verify(client, v.phone, real, "10.0.0.1").status_code == 200


# ---------------- N2: the worker runs only CityPulse jobs ----------------

def test_n2_worker_job_class_refuses_functions_outside_the_jobs_module():
    import redis
    from rq.serializers import JSONSerializer

    from app.worker import jobs
    from app.worker.safe_job import SafeJob

    conn = redis.Redis.from_url("redis://127.0.0.1:1/0")                  # never contacted: create() stays local
    ok = SafeJob.create("app.worker.jobs.process_report", args=("x",), connection=conn, serializer=JSONSerializer)
    assert ok.func is jobs.process_report
    for name in ("platform.node", "os.system", "builtins.eval", "app.worker.jobs.SessionLocal",
                 "app.worker.jobs.log", "app.worker.jobs._missing", "app.worker.jobs.pipeline.rescore"):
        job = SafeJob.create(name, connection=conn, serializer=JSONSerializer)
        with pytest.raises(PermissionError):
            job.func


def test_n2_enqueue_accepts_only_job_functions():
    from app.worker import queue
    for name in ("SessionLocal", "log", "uuid", "pipeline"):
        with pytest.raises(ValueError):
            queue.enqueue(name, "x")


# ---------------- N3: a password reset ends the old access tokens ----------------

def test_n3_password_reset_ends_existing_access_tokens_and_streams(client, ward):
    v = Citizen(client, "+8801711111111", ward)
    stolen = dict(v.h)                                                   # e.g. an attacker's copy of the session
    assert client.get("/api/me", headers=stolen).status_code == 200
    time.sleep(1.1)                                                      # the reset happens in a later second
    code = _reset_code(client, v.phone, "10.0.0.1")
    ticket = _verify(client, v.phone, code, "10.0.0.1").json()["ticket"]
    assert client.post("/api/auth/password/reset", json={"ticket": ticket, "new_password": "brand new pass 2"}).status_code == 200
    assert client.get("/api/me", headers=stolen).status_code == 401
    assert client.get("/api/stream", headers=stolen).status_code == 401
    r = client.post("/api/auth/login", headers={"X-Device-Id": v.device},
                    json={"phone": v.phone, "password": "brand new pass 2"})
    assert r.status_code == 200
    fresh = {"Authorization": f"Bearer {r.json()['access_token']}", "X-Device-Id": v.device}
    assert client.get("/api/me", headers=fresh).status_code == 200      # the new session works at once


# ---------------- N5: the price "1 per cell per day" rule under parallel requests ----------------

def test_n5_one_price_report_per_cell_per_day_holds_for_parallel_requests(citizens, db, monkeypatch):
    from app.models import Commodity, Market
    from app.routers import reports
    (a,) = citizens(1)
    m = Market(name_en="Real market", name_bn="বাজার", location="SRID=4326;POINT(90.4978 23.6232)", radius_m=150, source="field")
    com = Commodity(name_en="Onion", name_bn="পেঁয়াজ", variant="local", unit="kg")
    db.add_all([m, com])
    db.commit()
    data = {"commodity_id": str(com.id), "market_id": str(m.id), "price_bdt": "95",
            "observed_at": datetime.now(timezone.utc).isoformat()}
    real = reports._coords

    def slow(*args, **kw):
        time.sleep(1.0)                                                  # widen the gap between count and insert
        return real(*args, **kw)
    monkeypatch.setattr(reports, "_coords", slow)
    x, y = _twin(a), _twin(a)
    codes = _parallel(lambda: x.post("/api/reports/price", data=data).status_code,
                      lambda: y.post("/api/reports/price", data=data).status_code)
    assert sorted(codes) == [201, 429]


# ---------------- N6: the public health answer has no version details ----------------

def test_n6_health_through_the_proxy_hides_versions(client):
    body = client.get("/api/health").json()                              # the test client stands in for nginx
    assert body["status"] == "ok"
    assert not {"postgis", "migration", "tables", "config_hash", "categories"} & set(body)


def test_n8_a_failed_proxy_lookup_is_retried_within_seconds(monkeypatch):
    """The API starts before nginx, so the first lookup of "nginx" fails. It used to be cached for a minute, and in
    that minute every visitor shared nginx's IP in the rate limits (and the health check showed its details)."""
    import socket

    from app.config import settings
    from app.core import deps
    clock = [1000.0]
    monkeypatch.setattr(deps.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(settings, "TRUSTED_PROXIES", "nginx-under-test")
    deps._proxy_cache.clear()

    def down(*a, **kw):
        raise socket.gaierror("not up yet")
    monkeypatch.setattr(deps.socket, "getaddrinfo", down)
    assert "10.0.0.5" not in deps._trusted_proxies()
    monkeypatch.setattr(deps.socket, "getaddrinfo", lambda *a, **kw: [(2, 1, 6, "", ("10.0.0.5", 0))])
    clock[0] += 6
    assert "10.0.0.5" in deps._trusted_proxies()
    deps._proxy_cache.clear()


def test_n6_health_on_the_direct_port_keeps_the_details(client, monkeypatch):
    from app.core import deps
    monkeypatch.setattr(deps, "_trusted_proxies", lambda: frozenset())   # a direct caller (docker healthcheck, curl)
    body = client.get("/api/health").json()
    assert body["status"] == "ok" and body["migration"] and body["tables"] and body["config_hash"]
