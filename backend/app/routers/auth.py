"""Sign-up with mock OTP, login, refresh rotation, logout and password reset (W1, Q32, P12, U1, C7, C11).

Security notes (docs/AUDIT.md):
- A code is "sent" through `_deliver` (the SMS gateway; mocked: printed to the api log with OTP_TO_CONSOLE). Only a
  sign-up code may also appear on screen, and only with DEV_MODE: it creates a new account and takes nothing over.
  Reset and admin codes never reach the person who asked for them (H1).
- Only failed logins are counted, per source (phone + IP + device id), per phone and per IP, so strangers cannot
  lock the owner out (L2) and guessing spread over many IPs still hits the per-phone cap (M3).
- Admin login gives one answer for every failure and checks the account state (M3, L10).
- OTP tickets work once (L5). A sign-up code request answers the same whether or not the number has an account (L11).
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.core import ratelimit
from app.core.audit import audit
from app.core.deps import client_ip, device_hash, get_db
from app.core.params import get_params
from app.core.timeutil import now_utc
from app.core.tokens import (
    create_access_token, create_otp_ticket, issue_refresh, read_otp_ticket, revoke_all_for_user, revoke_family_of,
    rotate_refresh, use_otp_ticket,
)
from app.models import CollusionAlert, Consent, Device, OtpCode, User, UserAddress, Ward
from app.security.passwords import hash_password, needs_rehash, validate_password, verify_password
from app.security.phone import normalize_phone

router = APIRouter(prefix="/api/auth", tags=["Auth"])
REFRESH_COOKIE = "cp_refresh"
CONSENT_VERSION = "1.0"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PhoneIn(Strict):
    phone: str = Field(max_length=20)

    @field_validator("phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        return normalize_phone(v)


class OtpRequest(PhoneIn):
    purpose: Literal["signup", "reset"]


class OtpVerify(PhoneIn):
    purpose: Literal["signup", "reset", "admin"]
    code: str = Field(pattern=r"^\d{4,10}$")


class Consents(Strict):
    location: bool
    camera: bool
    research_use: bool


class AddressIn(Strict):
    kind: Literal["home", "work", "other"]
    ward_id: int | None = None   # null = outside the service area


class RegisterIn(Strict):
    ticket: str = Field(max_length=2000)
    display_name: str = Field(min_length=2, max_length=80)
    password: str = Field(max_length=128)
    consents: Consents
    addresses: list[AddressIn] = Field(min_length=1, max_length=20)
    preferred_module: Literal["green_guard", "price_patrol"] | None = None


class LoginIn(PhoneIn):
    password: str = Field(max_length=128)


class AdminOtpIn(PhoneIn):
    code: str = Field(pattern=r"^\d{4,10}$")
    password: str = Field(max_length=128)


class ResetIn(Strict):
    ticket: str = Field(max_length=2000)
    new_password: str = Field(max_length=128)


def _code_hash(phone: str, code: str) -> str:
    return hmac.new(settings.SECRET_KEY.encode(), f"{phone}:{code}".encode(), hashlib.sha256).hexdigest()


def _new_code() -> str:
    return "".join(str(secrets.randbelow(10)) for _ in range(get_params().otp.digits))


def _deliver(phone: str, purpose: str, code: str) -> None:
    """The SMS gateway (mocked for the defence, Q32; a real gateway is future work). With OTP_TO_CONSOLE the code is
    printed in `docker compose logs api` so the host can read it out to the phone's owner."""
    if settings.OTP_TO_CONSOLE:
        print(f"[OTP] {purpose} {phone} code={code}", flush=True)


def _sent(purpose: str, code: str | None) -> dict:
    """The answer to a code request. `dev_code` is a sign-up convenience for local demos only (H1)."""
    out = {"sent": True, "expires_in": get_params().otp.expiry_minutes * 60}
    if settings.DEV_MODE and purpose == "signup":
        out["dev_code"] = code or _new_code()       # no real code (number taken): a decoy that never works (L11)
    return out


def _send_otp(db: Session, phone: str, purpose: str) -> dict:
    p = get_params().otp
    code = _new_code()
    db.query(OtpCode).filter(OtpCode.phone == phone, OtpCode.purpose == purpose, OtpCode.used_at.is_(None)) \
        .update({OtpCode.used_at: now_utc()})          # only the newest code stays valid
    db.add(OtpCode(phone=phone, purpose=purpose, code_hash=_code_hash(phone, code),
                   expires_at=now_utc() + timedelta(minutes=p.expiry_minutes)))
    db.commit()
    _deliver(phone, purpose, code)
    return _sent(purpose, code)


def _login_keys(phone: str, ip: str | None, dev_hash: str | None) -> dict[str, int]:
    """Failure counters for one login attempt and their limits (AUDIT L2, M3)."""
    a = get_params().auth
    return {f"login:src:{phone}:{ip}:{dev_hash or '-'}": a.login_fail_per_attempt_source,
            f"login:phone:{phone}": a.login_fail_per_phone,
            f"login:ip:{ip}": a.login_fail_per_ip}


def _login_guard(keys: dict[str, int]) -> None:
    if ratelimit.blocked(keys, get_params().auth.window_s):
        raise HTTPException(status_code=429, detail="Too many login attempts. Try again in 10 minutes.")


def _login_failed(db: Session, user: User | None, ip: str | None, keys: dict[str, int], detail: str) -> HTTPException:
    ratelimit.fail(keys, get_params().auth.window_s)
    audit(db, actor_id=user.id if user else None, action="auth.login_failed", entity="user",
          entity_id=user.id if user else None, ip=ip)
    db.commit()
    return HTTPException(status_code=401, detail=detail)


def _login_ok(keys: dict[str, int]) -> None:
    ratelimit.clear(next(iter(keys)), get_params().auth.window_s)     # this source starts fresh after a success


def _check_otp(db: Session, phone: str, purpose: str, code: str) -> None:
    p = get_params().otp
    a = get_params().auth
    # Wrong codes are also counted per phone across every code sent, so asking for a new code (from new IPs) does not
    # give a guesser fresh tries (AUDIT N1). While the cap is reached even the right code waits.
    fails = {f"otp_fail:{purpose}:{phone}": a.otp_fail_per_phone}
    if ratelimit.blocked(fails, a.otp_fail_window_s):
        raise HTTPException(status_code=429, detail="Too many wrong codes for this number. Try again in an hour.")
    row = (db.query(OtpCode).filter(OtpCode.phone == phone, OtpCode.purpose == purpose, OtpCode.used_at.is_(None))
           .order_by(OtpCode.created_at.desc()).with_for_update().first())
    if row is None or row.expires_at <= now_utc():
        raise HTTPException(status_code=400, detail="This code has expired. Ask for a new one.")
    if row.attempts >= p.max_attempts:
        raise HTTPException(status_code=429, detail="Too many wrong tries. Ask for a new code.")
    row.attempts += 1
    if not hmac.compare_digest(row.code_hash, _code_hash(phone, code)):
        ratelimit.fail(fails, a.otp_fail_window_s)
        db.commit()
        left = p.max_attempts - row.attempts
        raise HTTPException(status_code=400, detail=f"That code is wrong. {left} tries left." if left else
                            "Too many wrong tries. Ask for a new code.")
    row.used_at = now_utc()
    db.commit()


def _set_refresh_cookie(response: Response, raw: str, days: int) -> None:
    response.set_cookie(REFRESH_COOKIE, raw, max_age=days * 86400, httponly=True, secure=settings.COOKIE_SECURE,
                        samesite="strict", path="/api/auth")


def _session_response(db: Session, response: Response, user: User) -> dict:
    raw, _ = issue_refresh(db, user)
    s = get_params().sessions
    _set_refresh_cookie(response, raw, s.admin_refresh_days if user.role == "admin" else s.refresh_days)
    return {"access_token": create_access_token(user), "token_type": "bearer",
            "user": {"id": str(user.id), "display_name": user.display_name, "role": user.role,
                     "preferred_module": user.preferred_module}}


def _device_violation(db: Session, device: Device, user_ids: list, ip: str | None, where: str) -> None:
    db.add(CollusionAlert(kind="device_violation", user_ids=user_ids, report_ids=[],
                          signals={"rule": "one account per device (C11)", "where": where}))
    audit(db, actor_id=None, action="auth.device_violation", entity="device", entity_id=device.id, ip=ip,
          after={"users": [str(u) for u in user_ids]})
    db.commit()


def _check_origin(request: Request) -> None:
    """CSRF guard for cookie-based endpoints: the Origin header must be our own site."""
    origin = request.headers.get("origin")
    allowed = {o.strip().rstrip("/") for o in settings.FRONTEND_ORIGIN.split(",") if o.strip()}
    if settings.DEV_MODE:
        allowed |= {"http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:8000", "http://127.0.0.1:8000"}
    if origin and origin.rstrip("/") not in allowed:
        raise HTTPException(status_code=403, detail="Request from another site was blocked")


@router.post("/otp/request")
def otp_request(body: OtpRequest, request: Request, db: Session = Depends(get_db)):
    ip = client_ip(request)
    a = get_params().auth
    msg = "Too many codes requested. Try again in 10 minutes."
    ratelimit.enforce(f"otp:ip:{ip}", a.otp_per_ip, a.window_s, msg)
    # Per phone AND IP first, so a stranger's requests use up their own allowance, not the owner's (L2).
    ratelimit.enforce(f"otp:phone_ip:{body.phone}:{ip}", a.otp_per_phone_and_ip, a.window_s, msg)
    ratelimit.enforce(f"otp:phone:{body.phone}", a.otp_per_phone, a.window_s, msg)
    exists = db.query(User).filter_by(phone=body.phone).first()
    if (body.purpose == "signup" and exists) or (body.purpose == "reset" and not exists):
        # The same answer as a real send, so the form never reveals which numbers have accounts (L11). A real SMS
        # gateway would tell the owner "you already have an account" instead of sending a code.
        if settings.OTP_TO_CONSOLE:
            print(f"[OTP] {body.purpose} {body.phone}: no code sent ("
                  f"{'number already has an account' if exists else 'no account'})", flush=True)
        return _sent(body.purpose, None)
    return _send_otp(db, body.phone, body.purpose)


@router.post("/otp/verify")
def otp_verify(body: OtpVerify, request: Request, db: Session = Depends(get_db)):
    ratelimit.enforce(f"otpv:ip:{client_ip(request)}", 30, 600)
    if body.purpose == "admin":
        raise HTTPException(status_code=400, detail="Use the admin login step for admin codes.")
    _check_otp(db, body.phone, body.purpose, body.code)
    return {"ticket": create_otp_ticket(body.phone, body.purpose)}


@router.post("/register", status_code=201)
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db),
             dev_hash: str | None = Depends(device_hash)):
    phone = read_otp_ticket(body.ticket, "signup")
    ip = client_ip(request)
    if not dev_hash:
        raise HTTPException(status_code=400, detail="Missing device id. Reload the app.")
    if not (body.consents.location and body.consents.camera and body.consents.research_use):
        raise HTTPException(status_code=422, detail="Tick all three permissions to continue.")   # C2
    problem = validate_password(body.password)
    if problem:
        raise HTTPException(status_code=422, detail=problem)
    if db.query(User).filter_by(phone=phone).first():
        raise HTTPException(status_code=409, detail="This number already has an account. Log in instead.")
    existing = db.query(Device).filter_by(device_hash=dev_hash).first()
    if existing:
        _device_violation(db, existing, [existing.user_id], ip, "sign-up")
        raise HTTPException(status_code=409, detail="This phone already has a CityPulse account. One account per device.")
    ward_ids = {a.ward_id for a in body.addresses if a.ward_id is not None}
    if ward_ids and db.query(Ward).filter(Ward.id.in_(ward_ids)).count() != len(ward_ids):
        raise HTTPException(status_code=422, detail="Choose wards from the list.")
    use_otp_ticket(body.ticket)                                      # every check passed: spend the ticket (L5)

    try:
        user = User(phone=phone, phone_verified=True, display_name=body.display_name.strip(),
                    pass_hash=hash_password(body.password), role="citizen", preferred_module=body.preferred_module)
        db.add(user)
        db.flush()
        db.add(Device(user_id=user.id, device_hash=dev_hash, last_seen=now_utc()))
        for purpose in ("location", "camera", "research_use"):
            db.add(Consent(user_id=user.id, purpose=purpose, granted=True, version=CONSENT_VERSION))
        seen = set()
        for a in body.addresses:
            if (a.kind, a.ward_id) in seen:
                continue
            seen.add((a.kind, a.ward_id))
            db.add(UserAddress(user_id=user.id, ward_id=a.ward_id, kind=a.kind))
        audit(db, actor_id=user.id, action="auth.register", entity="user", entity_id=user.id, ip=ip)
        out = _session_response(db, response, user)
        db.commit()
    except IntegrityError as exc:
        # Two sign-ups at the same moment (double tap, two tabs): the unique indexes on the phone and the device
        # stop the second one. Answer like the checks above instead of a 500 (L7).
        db.rollback()
        if "devices_device_hash_key" in str(exc.orig):
            raise HTTPException(status_code=409, detail="This phone already has a CityPulse account. One account per device.")
        raise HTTPException(status_code=409, detail="This number already has an account. Log in instead.")
    return out


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db),
          dev_hash: str | None = Depends(device_hash)):
    ip = client_ip(request)
    keys = _login_keys(body.phone, ip, dev_hash)
    _login_guard(keys)
    user = db.query(User).filter_by(phone=body.phone).first()
    ok = verify_password(body.password, user.pass_hash if user else None)
    if not ok or user is None or user.state == "deleted":
        raise _login_failed(db, user, ip, keys, "Phone number or password is wrong.")
    if user.state == "suspended":
        raise HTTPException(status_code=403, detail="This account is suspended.")
    if user.role == "admin":
        # Admins need an OTP every time (W); the code is sent now and checked by /login/admin.
        return {"otp_required": True, **_send_otp(db, user.phone, "admin")}
    if not dev_hash:
        raise HTTPException(status_code=400, detail="Missing device id. Reload the app.")
    dev = db.query(Device).filter_by(device_hash=dev_hash).first()
    if dev and dev.user_id != user.id:
        _device_violation(db, dev, [dev.user_id, user.id], ip, "login")
        raise HTTPException(status_code=409, detail="This phone is linked to another CityPulse account.")
    if dev is None:
        # Device ids are made by the browser, so a new one costs nothing. Cap how many new devices an account may
        # add, and record each one, so "one account per device" and the device rules cannot be farmed (M4).
        a = get_params().auth
        since = now_utc() - timedelta(days=a.new_devices_days)
        recent = db.query(func.count(Device.id)).filter(Device.user_id == user.id, Device.first_seen >= since).scalar()
        if recent >= a.new_devices_per_user:
            audit(db, actor_id=user.id, action="auth.device_limit", entity="user", entity_id=user.id, ip=ip,
                  after={"devices_in_window": recent})
            db.commit()
            raise HTTPException(status_code=429, detail="This account was used on too many new devices lately. "
                                "Log in on a phone you used before, or try again later.")
        dev = Device(user_id=user.id, device_hash=dev_hash, last_seen=now_utc())
        db.add(dev)
        db.flush()
        audit(db, actor_id=user.id, action="auth.new_device", entity="device", entity_id=dev.id, ip=ip)
    else:
        dev.last_seen = now_utc()
    if needs_rehash(user.pass_hash):
        user.pass_hash = hash_password(body.password)
    audit(db, actor_id=user.id, action="auth.login", entity="user", entity_id=user.id, ip=ip)
    try:
        out = _session_response(db, response, user)
        db.commit()
    except IntegrityError:
        db.rollback()                       # the same new device id sent twice at once (L7)
        raise HTTPException(status_code=409, detail="Login is already in progress. Try again.")
    _login_ok(keys)
    return out


@router.post("/login/admin")
def login_admin(body: AdminOtpIn, request: Request, response: Response, db: Session = Depends(get_db),
                dev_hash: str | None = Depends(device_hash)):
    """Second admin step. Every failure (password, code, account state) gets the same answer, is counted with the
    same limits as /login and is audited, so this route cannot be used to test admin passwords (M3, L10)."""
    ip = client_ip(request)
    keys = _login_keys(body.phone, ip, dev_hash)
    _login_guard(keys)
    user = db.query(User).filter_by(phone=body.phone, role="admin").first()
    ok = verify_password(body.password, user.pass_hash if user else None)
    if ok and user is not None and user.state not in ("suspended", "deleted"):
        try:
            _check_otp(db, body.phone, "admin", body.code)      # password and code are judged together
        except HTTPException:
            ok = False
    else:
        ok = False
    if not ok:
        raise _login_failed(db, user, ip, keys, "Phone number, password or code is wrong.")
    audit(db, actor_id=user.id, action="auth.login_admin", entity="user", entity_id=user.id, ip=ip)
    out = _session_response(db, response, user)
    db.commit()
    _login_ok(keys)
    return out


@router.post("/refresh")
def refresh(request: Request, response: Response, db: Session = Depends(get_db),
            cp_refresh: str | None = Cookie(default=None)):
    _check_origin(request)
    if not cp_refresh:
        raise HTTPException(status_code=401, detail="Not signed in")
    user, new_raw = rotate_refresh(db, cp_refresh)
    s = get_params().sessions
    _set_refresh_cookie(response, new_raw, s.admin_refresh_days if user.role == "admin" else s.refresh_days)
    token = create_access_token(user)
    db.commit()
    return {"access_token": token, "token_type": "bearer",
            "user": {"id": str(user.id), "display_name": user.display_name, "role": user.role,
                     "preferred_module": user.preferred_module}}


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: Session = Depends(get_db),
           cp_refresh: str | None = Cookie(default=None)):
    _check_origin(request)
    revoke_family_of(db, cp_refresh)
    db.commit()
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth")
    response.status_code = 204
    return response


@router.post("/password/reset")
def password_reset(body: ResetIn, request: Request, db: Session = Depends(get_db)):
    phone = read_otp_ticket(body.ticket, "reset")
    problem = validate_password(body.new_password)
    if problem:
        raise HTTPException(status_code=422, detail=problem)
    user = db.query(User).filter_by(phone=phone).first()
    if user is None or user.state == "deleted":
        raise HTTPException(status_code=400, detail="Start again.")
    use_otp_ticket(body.ticket)                                      # a reset ticket works once (L5)
    user.pass_hash = hash_password(body.new_password)
    revoke_all_for_user(db, user.id)
    user.tokens_valid_after = now_utc()        # access tokens already handed out stop working too (AUDIT N3)
    audit(db, actor_id=user.id, action="auth.password_reset", entity="user", entity_id=user.id, ip=client_ip(request))
    db.commit()
    return {"ok": True}
