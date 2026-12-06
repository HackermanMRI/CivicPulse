"""FastAPI dependencies: database session, current user, roles, client info."""
from __future__ import annotations

import hashlib
import ipaddress
import socket
import time
import uuid

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy.orm import Session

from app.core.tokens import decode_token
from app.database import get_db
from app.models import Device, User

__all__ = ["get_db", "current_user", "optional_user", "require_admin", "require_citizen", "client_ip", "device_hash"]


def _bearer(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return None


def token_ended(user: User, payload: dict) -> bool:
    """True when the access token was issued before the user's sessions were ended (password reset, stolen refresh
    token; AUDIT N3). `iat` has whole seconds, so the cut-off is rounded down: a token made in that same second, like
    the new login right after a reset, still works."""
    cut = user.tokens_valid_after
    return cut is not None and int(payload.get("iat", 0)) < int(cut.timestamp())


def _load_user(db: Session, token: str) -> User:
    payload = decode_token(token, "access")
    try:
        uid = uuid.UUID(payload["sub"])
    except ValueError:
        raise HTTPException(status_code=401, detail="Not signed in")
    user = db.get(User, uid)
    if user is None or user.state == "deleted" or token_ended(user, payload):
        raise HTTPException(status_code=401, detail="Not signed in")
    if user.state == "suspended":
        raise HTTPException(status_code=403, detail="This account is suspended.")
    return user


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = _bearer(request)
    if not token:
        raise HTTPException(status_code=401, detail="Not signed in")
    return _load_user(db, token)


def optional_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    token = _bearer(request)
    return _load_user(db, token) if token else None


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Admins only")
    return user


def require_citizen(user: User = Depends(current_user)) -> User:
    """Admin accounts cannot report or vote (W5)."""
    if user.role != "citizen":
        raise HTTPException(status_code=403, detail="Admin accounts cannot report or vote.")
    return user


_proxy_cache: dict[str, tuple[float, frozenset[str]]] = {}


def _trusted_proxies() -> frozenset[str]:
    """The addresses in TRUSTED_PROXIES. Host names (the nginx container) are resolved and cached for a minute,
    because nginx starts after the API and may get a new address when it is re-created."""
    from app.config import settings

    raw = settings.TRUSTED_PROXIES
    hit = _proxy_cache.get(raw)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    out: set[str] = set()
    unresolved = False
    for entry in (e.strip() for e in raw.split(",")):
        if not entry:
            continue
        out.add(entry)                                           # an IP literal, or a test client's name
        try:
            ipaddress.ip_address(entry)
        except ValueError:
            try:
                out.update(info[4][0] for info in socket.getaddrinfo(entry, None))
            except OSError:
                unresolved = True                                # nginx not up yet: trust nobody for now
    result = frozenset(out)
    # The API starts before nginx. A failed lookup is retried after 5 s, not 60, so for at most a few seconds after
    # nginx (re)starts every visitor shares nginx's IP in the rate limits (AUDIT N8).
    _proxy_cache[raw] = (time.monotonic() + (5 if unresolved else 60), result)
    return result


def client_ip(request: Request) -> str | None:
    """The caller's IP for rate limits and audit hashes. nginx overwrites X-Real-IP with the real address, so the
    header is believed only when the connection comes from nginx itself; a client talking to port 8000 directly
    cannot pick its own IP (AUDIT L12)."""
    peer = request.client.host if request.client else None
    if peer and peer in _trusted_proxies():
        return request.headers.get("x-real-ip") or peer
    return peer


def via_proxy(request: Request) -> bool:
    """True when the request came in through nginx, i.e. from the public side (AUDIT N6)."""
    peer = request.client.host if request.client else None
    return bool(peer) and peer in _trusted_proxies()


def device_hash(x_device_id: str | None = Header(default=None)) -> str | None:
    """The app sends its random device id; only its SHA-256 is ever stored (C11)."""
    if not x_device_id:
        return None
    if not 16 <= len(x_device_id) <= 128:
        raise HTTPException(status_code=400, detail="Invalid device id")
    return hashlib.sha256(x_device_id.encode()).hexdigest()


def require_device(db: Session, user: User, dev_hash: str | None) -> Device:
    """The device must already belong to this user (registered at sign-up or login)."""
    if not dev_hash:
        raise HTTPException(status_code=400, detail="Missing device id. Reload the app.")
    dev = db.query(Device).filter_by(device_hash=dev_hash).first()
    if dev is None or dev.user_id != user.id:
        raise HTTPException(status_code=403, detail="This device is not linked to your account. Log in again.")
    return dev
