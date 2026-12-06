"""Regression tests for docs/AUDIT.md (7 Dec 2026). One test (or two) per finding, named after its ID.

Each test was written first and failed against commit 8281921, then the root cause was fixed.
"""
from __future__ import annotations

import copy
import csv
import io
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
from PIL import Image

from app.models import AuditLog, Event, Notification, Report, ScoringRun, User, Vote
from app.security.passwords import hash_password
from tests.api.conftest import OUTBOX, Citizen, otp_code, photo_bytes

NEAR = {"lat": "23.62411", "lon": "90.49911", "accuracy": "8"}     # about 1 m from the default report spot


def _admin_user(db, phone="+8801744444444", password="admin pass 123") -> User:
    u = User(phone=phone, phone_verified=True, display_name="Admin", role="admin", pass_hash=hash_password(password))
    db.add(u)
    db.commit()
    return u


def _uploads() -> int:
    from app.config import settings
    return sum(1 for p in Path(settings.UPLOAD_DIR).rglob("*.jpg"))


def _parallel(fn_a, fn_b) -> list:
    """Run two requests at the same moment, each through its own test client (like two phones)."""
    out: list = []

    def run(fn):
        out.append(fn())
    threads = [threading.Thread(target=run, args=(f,)) for f in (fn_a, fn_b)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    return out


def _twin(c: Citizen) -> Citizen:
    """The same person on a second connection (a second tab or a double tap)."""
    from app.main import app
    twin = copy.copy(c)
    twin.client = TestClient(app, raise_server_exceptions=False)
    return twin


# ---------------- High ----------------

def test_h1_reset_and_admin_codes_never_reach_the_requester(client, ward, db):
    Citizen(client, "+8801711111111", ward)
    r = client.post("/api/auth/otp/request", json={"phone": "+8801711111111", "purpose": "reset"})
    assert r.status_code == 200 and "dev_code" not in r.json()          # only the phone owner gets it
    assert OUTBOX[("+8801711111111", "reset")]
    _admin_user(db)
    r = client.post("/api/auth/login", json={"phone": "+8801744444444", "password": "admin pass 123"})
    assert r.json()["otp_required"] is True and "dev_code" not in r.json()
    code = OUTBOX[("+8801744444444", "admin")]
    r = client.post("/api/auth/login/admin", json={"phone": "+8801744444444", "password": "admin pass 123", "code": code})
    assert r.status_code == 200


# ---------------- Medium ----------------

def _map_ids(c: Citizen, status: str) -> set[str]:
    feats = c.get("/api/insights/map", params={"days": 7, "status": status}).json()["features"]
    return {f["properties"]["id"] for f in feats}


def test_m1_map_status_filter_never_reveals_an_unvoted_status(citizens, db):
    a, b = citizens(2)
    rid = a.civic().json()["id"]
    for s in ("strongly_supported", "supported", "uncertain", "not_supported"):
        assert rid not in _map_ids(b, s)                                  # b has not voted: no status oracle
    status = db.get(Report, uuid.UUID(rid)).status
    assert rid in _map_ids(a, status)                                     # the reporter may filter their own
    assert b.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "far_away"}).status_code == 201
    db.expire_all()
    assert rid in _map_ids(b, db.get(Report, uuid.UUID(rid)).status)      # after voting the filter works
    assert rid in _map_ids(b, "all")


def test_m2_pinned_status_updates_only_reach_people_who_may_see_the_status(citizens, db):
    from app.services.pipeline import _notify_status_change
    a, b, c = citizens(3)
    rid = a.civic().json()["id"]
    assert c.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "far_away"}).status_code == 201
    for who in (b, c):
        assert who.client.put(f"/api/reports/{rid}/saved", headers=who.h).status_code == 200
    db.expire_all()
    report = db.get(Report, uuid.UUID(rid))
    old = report.status
    report.status = "not_supported" if old != "not_supported" else "supported"
    _notify_status_change(db, report, old)
    db.flush()
    got = {str(u) for u, in db.query(Notification.user_id).filter(Notification.kind == "pinned_report_status").all()}
    db.rollback()
    assert str(c.id) in got                                               # voted: may see the status
    assert str(b.id) not in got                                           # only pinned: blind voting holds


def test_m3_admin_login_gives_one_answer_audits_and_limits_per_phone(client, db):
    _admin_user(db)
    client.post("/api/auth/login", json={"phone": "+8801744444444", "password": "admin pass 123"})   # a code is out
    wrong_pw = client.post("/api/auth/login/admin", json={"phone": "+8801744444444", "password": "guess guess 1",
                                                          "code": "123456"})
    right_pw = client.post("/api/auth/login/admin", json={"phone": "+8801744444444", "password": "admin pass 123",
                                                          "code": "000000"})
    assert wrong_pw.status_code == right_pw.status_code == 401            # the first factor does not leak
    assert wrong_pw.json() == right_pw.json()
    assert db.query(AuditLog).filter_by(action="auth.login_failed").count() >= 2
    codes = [client.post("/api/auth/login/admin", headers={"X-Real-IP": f"10.0.{i}.1", "X-Device-Id": uuid.uuid4().hex * 2},
                         json={"phone": "+8801744444444", "password": f"guess {i} x", "code": "123456"}).status_code
             for i in range(40)]
    assert 429 in codes                                                   # many IPs still hit the per-phone cap


def _login(client, phone, device, password="correct horse 1", ip=None):
    headers = {"X-Device-Id": device}
    if ip:
        headers["X-Real-IP"] = ip
    return client.post("/api/auth/login", headers=headers, json={"phone": phone, "password": password})


def test_m4_new_devices_per_account_are_capped_and_audited(client, citizens, db):
    (a,) = citizens(1)
    codes = [_login(client, a.phone, uuid.uuid4().hex * 2).status_code for _ in range(4)]
    assert codes[:2] == [200, 200] and codes[2:] == [429, 429]            # 3 devices in all, then no more
    assert db.query(AuditLog).filter_by(action="auth.new_device").count() == 2


def test_m4_one_person_with_three_devices_cannot_resolve_an_event(client, citizens, db):
    reporters = citizens(4)
    voter = reporters.pop()
    rids = [c.civic(seed=10 + i, ward_lat=23.6241 + i * 0.00005).json()["id"] for i, c in enumerate(reporters)]
    db.expire_all()
    events = {db.get(Report, uuid.UUID(r)).event_id for r in rids}
    assert len(events) == 1 and None not in events                        # three reports, one event
    for i, rid in enumerate(rids):
        if i:                                                             # the same person on another "device"
            voter.device = uuid.uuid4().hex * 2
            r = _login(client, voter.phone, voter.device)
            assert r.status_code == 200, r.text
            voter.token = r.json()["access_token"]
        tok = voter.capture("verification", rid)
        r = voter.post(f"/api/reports/{rid}/votes", data={"decision": "fixed_now", "mode": "on_spot", **NEAR,
                                                          "capture_token": tok},
                       files={"photo": ("v.jpg", photo_bytes(50 + i), "image/jpeg")})
        assert r.status_code == 201, r.text
    db.expire_all()
    assert db.get(Event, events.pop()).resolved_at is None                # 3 devices, but only 1 person


def test_m5_research_export_respects_consent_and_escapes_formulas(citizens, db, tmp_path):
    from app.research import export_for_labelling
    a, b, c = citizens(3)
    a.civic(seed=1, description='=HYPERLINK("http://evil.example","open")')
    b.civic(seed=2, ward_lat=23.6260)
    c.civic(seed=3, ward_lat=23.6280)
    assert b.post("/api/me/consents", json={"purpose": "research_use", "granted": False}).status_code == 200
    db.get(User, uuid.UUID(c.id)).state = "deleted"                      # deleted (anonymised) accounts are left out
    db.commit()
    n = export_for_labelling(db, tmp_path / "exp")
    rows = list(csv.DictReader((tmp_path / "exp" / "reports.csv").read_text(encoding="utf-8").splitlines()))
    assert n == 1 and len(rows) == 1
    assert rows[0]["description"].startswith("'=")                       # shown as text, never run as a formula


def test_m7_starlette_has_the_published_dos_fixes():
    import starlette
    version = tuple(int(x) for x in starlette.__version__.split(".")[:3])
    assert version >= (0, 49, 1)                                          # CVE-2025-54121, CVE-2025-62727


# The lowest version of each package that clears every advisory pip-audit listed for the api image on 7 Dec 2026
# (M7's own suggested fix: run pip-audit, then upgrade). Re-run pip-audit before the defence build.
AUDIT_MINIMUMS = {"starlette": (1, 3, 1), "python-multipart": (0, 0, 31), "pyjwt": (2, 15, 0), "pillow": (13, 0, 0)}


def test_m7_no_package_below_the_pip_audit_fix_versions():
    from importlib.metadata import version as installed

    def ver(name):
        return tuple(int("".join(c for c in x if c.isdigit()) or 0) for x in installed(name).split(".")[:3])

    old = {name: installed(name) for name, need in AUDIT_MINIMUMS.items() if ver(name) < need}
    assert old == {}


def test_m8_two_tabs_refreshing_together_stay_signed_in(client, ward):
    Citizen(client, "+8801711111111", ward)
    first = client.cookies.get("cp_refresh")
    assert client.post("/api/auth/refresh").status_code == 200           # tab 1
    client.cookies.set("cp_refresh", first, path="/api/auth")            # tab 2 sent the same cookie a moment later
    assert client.post("/api/auth/refresh").status_code == 200
    assert client.post("/api/auth/refresh").status_code == 200           # and the session goes on


def test_m9_public_profile_hides_reputation_from_other_citizens(citizens):
    a, b = citizens(2)
    rid = a.civic().json()["id"]
    b.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "far_away"})
    seen = b.get(f"/api/people/{a.id}").json()
    assert "reputation" not in seen and "credible_reports" not in seen["stats"]
    own = a.get(f"/api/people/{a.id}").json()
    assert own["reputation"]["display"] is not None and "credible_reports" in own["stats"]


# ---------------- Known issues K1–K5 ----------------

def test_k1_hiding_a_report_refreshes_its_price_cell_and_event(client, citizens, db):
    from app.models import Commodity, Market, VerifiedPrice
    from tests.api.test_reports import _admin
    a, b, c = citizens(3)
    m = Market(name_en="Real market", name_bn="বাজার", location="SRID=4326;POINT(90.4978 23.6232)", radius_m=150, source="field")
    com = Commodity(name_en="Onion", name_bn="পেঁয়াজ", variant="local", unit="kg")
    db.add_all([m, com])
    db.commit()
    now = datetime.now(timezone.utc).isoformat()
    pids = [who.post("/api/reports/price", data={"commodity_id": str(com.id), "market_id": str(m.id), "price_bdt": p,
                                                  "observed_at": now, "lat": "23.6233", "lon": "90.4979", "accuracy": "10"})
            .json()["id"] for who, p in ((a, "95"), (b, "96"), (c, "97"))]
    civic = [a.civic(seed=1).json()["id"], b.civic(seed=2).json()["id"]]  # two reports, one event
    h = _admin(client, db)
    vp = db.query(VerifiedPrice).filter_by(commodity_id=com.id, market_id=m.id).one()
    before = vp.computed_at
    runs_before = db.query(ScoringRun).filter_by(report_id=uuid.UUID(civic[1])).count()
    assert client.post(f"/api/admin/reports/{pids[0]}/hide", headers=h, json={"reason": "fake price"}).status_code == 200
    assert client.post(f"/api/admin/reports/{civic[0]}/hide", headers=h, json={"reason": "abusive text"}).status_code == 200
    db.expire_all()
    vp = db.query(VerifiedPrice).filter_by(commodity_id=com.id, market_id=m.id).one()
    assert vp.computed_at > before and uuid.UUID(pids[0]) not in (vp.report_ids or [])
    assert db.query(ScoringRun).filter_by(report_id=uuid.UUID(civic[1])).count() > runs_before


def test_k1_auto_hide_refreshes_the_event_too(citizens, db):
    from app.worker import jobs
    a, b = citizens(2)
    first, second = a.civic(seed=1).json()["id"], b.civic(seed=2).json()["id"]
    r = db.get(Report, uuid.UUID(first))
    r.flags = list(r.flags or []) + ["requires_more_verification"]
    r.uncertainty = 0.95
    r.submitted_at = datetime.now(timezone.utc) - timedelta(days=8)
    db.commit()
    runs_before = db.query(ScoringRun).filter_by(report_id=uuid.UUID(second)).count()
    assert jobs.auto_hide() == 1
    db.expire_all()
    assert db.query(ScoringRun).filter_by(report_id=uuid.UUID(second)).count() > runs_before


def test_k2_upgrade_with_a_copied_photo_keeps_the_earlier_vote(citizens, db):
    a, b = citizens(2)
    same = photo_bytes(5)
    rid = a.civic(photo=same).json()["id"]
    r = b.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "same_ward", **NEAR})
    assert r.json()["vote_result"]["mode_verified"] == "same_ward"
    tok = b.capture("verification", rid)
    r = b.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "on_spot", **NEAR, "capture_token": tok},
               files={"photo": ("v.jpg", same, "image/jpeg")})
    assert r.status_code == 422 and "earlier vote is kept" in r.json()["detail"]
    live = db.query(Vote).filter(Vote.voter_id == uuid.UUID(b.id), Vote.replaced_at.is_(None)).all()
    assert len(live) == 1 and live[0].mode_verified == "same_ward"


def test_k3_failed_votes_and_copied_photos_leave_no_files(citizens):
    a, b, c = citizens(3)
    rid = a.civic(seed=1).json()["id"]
    before = _uploads()
    tok = b.capture("verification", rid)
    far = {"lat": "23.70", "lon": "90.40", "accuracy": "8"}
    for i in range(3):                                                    # the same token, again and again
        r = b.post(f"/api/reports/{rid}/votes", data={"decision": "fixed_now", "mode": "on_spot", **far,
                                                      "capture_token": tok},
                   files={"photo": ("v.jpg", photo_bytes(60 + i), "image/jpeg")})
        assert r.status_code == 422
    assert _uploads() == before
    tok = c.capture("verification", rid)
    r = c.post(f"/api/reports/{rid}/votes", data={"decision": "confirm", "mode": "on_spot", **NEAR, "capture_token": tok},
               files={"photo": ("v.jpg", photo_bytes(1), "image/jpeg")})     # a copy of the report photo
    assert r.status_code == 201 and r.json()["vote_result"]["mode_verified"] != "on_spot"
    assert _uploads() == before                                           # the copy is not kept on disk


def test_k4_live_push_waits_for_the_commit(citizens, db, monkeypatch):
    from app.services import notify as N
    (a,) = citizens(1)
    sent = []
    monkeypatch.setattr(N, "_publish", lambda uid, payload: sent.append(payload))
    N.notify(db, uuid.UUID(a.id), "own_report_status", {"text": "rolled back"})
    assert sent == []
    db.rollback()
    assert sent == []                                                     # never pushed: the row does not exist
    N.notify(db, uuid.UUID(a.id), "own_report_status", {"text": "kept"})
    db.commit()
    assert [p["payload"]["text"] for p in sent] == ["kept"]


def test_k5_photo_reuse_check_compares_in_the_database(citizens, db, monkeypatch):
    from app.services import pipeline
    a, b = citizens(2)
    original = photo_bytes(11)
    a.civic(photo=original, seed=11)
    out = io.BytesIO()
    Image.open(io.BytesIO(original)).save(out, format="JPEG", quality=60)  # same picture, different bytes
    monkeypatch.setattr(pipeline, "hamming", lambda *x: (_ for _ in ()).throw(AssertionError("compared in Python")),
                        raising=False)
    rid = b.civic(photo=out.getvalue(), ward_lat=23.6260).json()["id"]
    db.expire_all()
    r = db.get(Report, uuid.UUID(rid))
    assert r.visibility == "auto_hidden" and "suspicious" in r.flags     # near-copy still caught


# ---------------- Low ----------------

def test_l1_one_civic_report_per_day_holds_for_parallel_requests(citizens, monkeypatch):
    from app.routers import reports
    (a,) = citizens(1)
    t1, t2 = a.capture(), a.capture()
    real = reports.check_token

    def slow(*args, **kw):
        time.sleep(1.0)                                                   # widen the gap between count and insert
        return real(*args, **kw)
    monkeypatch.setattr(reports, "check_token", slow)
    x, y = _twin(a), _twin(a)
    codes = _parallel(lambda: x.civic(token=t1, seed=1).status_code, lambda: y.civic(token=t2, seed=2).status_code)
    assert sorted(codes) == [201, 429]


def test_l2_strangers_cannot_lock_someone_out_of_login_or_codes(client, ward):
    v = Citizen(client, "+8801711111111", ward)
    attacker = uuid.uuid4().hex * 2
    for i in range(12):                                                   # same Wi-Fi (same IP), wrong passwords
        assert _login(client, v.phone, attacker, password=f"wrong guess {i}").status_code in (401, 429)
    assert _login(client, v.phone, v.device).status_code == 200          # the owner still gets in
    for _ in range(3):
        client.post("/api/auth/otp/request", headers={"X-Real-IP": "10.1.1.1"}, json={"phone": v.phone, "purpose": "reset"})
    r = client.post("/api/auth/otp/request", headers={"X-Real-IP": "10.2.2.2"}, json={"phone": v.phone, "purpose": "reset"})
    assert r.status_code == 200                                           # and can still ask for a reset code


def test_l3_a_report_that_keeps_failing_is_not_requeued_forever(citizens, db, monkeypatch):
    from app.worker import jobs, queue
    (a,) = citizens(1)
    rid = a.civic().json()["id"]
    r = db.get(Report, uuid.UUID(rid))
    r.status, r.submitted_at = "pending", datetime.now(timezone.utc) - timedelta(hours=1)
    db.commit()
    queued = []
    monkeypatch.setattr(queue, "enqueue", lambda job, *args: queued.append(args[0]) or True)
    for _ in range(8):
        jobs.requeue_pending()
    assert 1 <= len(queued) <= 5                                          # gives up after a few tries


def _big_png(w=5000, h=4000) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), (10, 120, 30)).save(out, format="PNG")      # 20 MP, but only a few kB on the wire
    return out.getvalue()


def test_l4_huge_lossless_images_are_refused_before_decoding(citizens):
    (a,) = citizens(1)
    png = _big_png()
    assert len(png) < 1024 * 1024
    assert a.civic(photo=png).status_code == 413
    assert a.client.put("/api/me/avatar", headers=a.h, files={"photo": ("a.png", png, "image/png")}).status_code == 413


def test_l5_a_reset_ticket_works_only_once(client, ward):
    v = Citizen(client, "+8801711111111", ward)
    r = client.post("/api/auth/otp/request", json={"phone": v.phone, "purpose": "reset"})
    code = otp_code(r, v.phone, "reset")
    ticket = client.post("/api/auth/otp/verify", json={"phone": v.phone, "purpose": "reset", "code": code}).json()["ticket"]
    assert client.post("/api/auth/password/reset", json={"ticket": ticket, "new_password": "brand new pass 2"}).status_code == 200
    assert client.post("/api/auth/password/reset", json={"ticket": ticket, "new_password": "another pass 33"}).status_code == 400


def test_l6_open_live_streams_per_user_are_capped(citizens):
    from app.core import ratelimit
    from app.core.params import get_params
    (a,) = citizens(1)
    limit = get_params().auth.streams_per_user
    for _ in range(limit):
        assert ratelimit.acquire_slot(f"stream:{a.id}", limit, 960)       # streams already open elsewhere
    assert a.get("/api/stream").status_code == 429


def test_l7_double_tap_vote_answers_409_not_500(citizens, monkeypatch):
    from app.routers import votes
    a, b = citizens(2)
    rid = a.civic().json()["id"]
    real = votes.reputation_of

    def slow(*args, **kw):
        time.sleep(1.0)
        return real(*args, **kw)
    monkeypatch.setattr(votes, "reputation_of", slow)
    x, y = _twin(b), _twin(b)
    vote = {"decision": "confirm", "mode": "far_away"}
    codes = _parallel(lambda: x.post(f"/api/reports/{rid}/votes", data=vote).status_code,
                      lambda: y.post(f"/api/reports/{rid}/votes", data=vote).status_code)
    assert sorted(codes) == [201, 409]


def test_l7_two_sign_ups_on_one_device_at_once_answer_409(client, ward, monkeypatch):
    from app.main import app
    from app.routers import auth
    tickets = []
    for phone in ("+8801711111111", "+8801722222222"):
        r = client.post("/api/auth/otp/request", json={"phone": phone, "purpose": "signup"})
        code = otp_code(r, phone, "signup")
        tickets.append(client.post("/api/auth/otp/verify", json={"phone": phone, "purpose": "signup", "code": code}).json()["ticket"])
    real = auth.hash_password

    def slow(pw):
        time.sleep(1.0)
        return real(pw)
    monkeypatch.setattr(auth, "hash_password", slow)
    device = uuid.uuid4().hex * 2

    def signup(ticket):
        c = TestClient(app, raise_server_exceptions=False)
        return c.post("/api/auth/register", headers={"X-Device-Id": device}, json={
            "ticket": ticket, "display_name": "Twin", "password": "correct horse 1",
            "consents": {"location": True, "camera": True, "research_use": True},
            "addresses": [{"kind": "home", "ward_id": ward}]}).status_code
    codes = _parallel(lambda: signup(tickets[0]), lambda: signup(tickets[1]))
    assert sorted(codes) == [201, 409]


def test_l8_account_deletion_needs_the_password(citizens):
    (a,) = citizens(1)
    delete = lambda body=None: a.client.request("DELETE", "/api/me", headers=a.h, json=body)   # noqa: E731
    assert delete().status_code == 422
    assert delete({"password": "not my password"}).status_code == 403
    assert a.get("/api/me").status_code == 200                            # still there
    assert delete({"password": "correct horse 1"}).status_code == 204


def test_l9_fresh_capture_tokens_are_limited_per_day(citizens):
    from app.core import ratelimit
    from app.core.params import get_params
    (a,) = citizens(1)
    limit = get_params().capture.report_per_day
    codes = []
    for _ in range(limit + 1):
        ratelimit.reset_memory()                                          # not the per-minute burst limit
        codes.append(a.post("/api/capture-tokens", json={"purpose": "report"}).status_code)
    assert codes[:limit] == [201] * limit and codes[-1] == 429


def test_l10_a_suspended_admin_cannot_finish_the_login(client, db):
    admin = _admin_user(db)
    r = client.post("/api/auth/login", json={"phone": admin.phone, "password": "admin pass 123"})
    code = otp_code(r, admin.phone, "admin")
    admin.state = "suspended"
    db.commit()
    r = client.post("/api/auth/login/admin", json={"phone": admin.phone, "password": "admin pass 123", "code": code})
    assert r.status_code in (401, 403) and "access_token" not in r.json()


def test_l11_signup_code_request_does_not_reveal_existing_accounts(client, ward):
    Citizen(client, "+8801711111111", ward)
    taken = client.post("/api/auth/otp/request", json={"phone": "+8801711111111", "purpose": "signup"})
    free = client.post("/api/auth/otp/request", json={"phone": "+8801722222222", "purpose": "signup"})
    assert taken.status_code == free.status_code == 200
    assert set(taken.json()) == set(free.json())


def test_l12_client_ip_header_is_trusted_only_from_the_proxy(monkeypatch):
    from app.config import settings
    from app.core import deps
    req = SimpleNamespace(headers={"x-real-ip": "1.2.3.4"}, client=SimpleNamespace(host="203.0.113.5"))
    monkeypatch.setattr(settings, "TRUSTED_PROXIES", "nginx")
    assert deps.client_ip(req) == "203.0.113.5"                           # a direct caller cannot fake its IP
    monkeypatch.setattr(settings, "TRUSTED_PROXIES", "203.0.113.5")
    assert deps.client_ip(req) == "1.2.3.4"                               # nginx may tell us the real one
