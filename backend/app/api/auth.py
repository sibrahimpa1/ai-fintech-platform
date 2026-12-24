"""Login (local provider) and the current user."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict, deque

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.security import audit
from app.security.auth import PERMISSIONS, Principal, authenticate, client_ip, current_user, issue_token

router = APIRouter(prefix="/api/auth", tags=["auth"])

MAX_FAILURES, WINDOW, MAX_KEYS = 10, 300, 10_000  # failures per key per 5 minutes
_failures: OrderedDict[str, deque] = OrderedDict()
_failures_lock = threading.Lock()


class LoginIn(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(max_length=200)


def _recent(key: str, now: float) -> deque:
    q = _failures.get(key) or deque()
    while q and now - q[0] > WINDOW:
        q.popleft()
    return q


def _check_limit(*keys: str) -> None:
    """Failed logins count against the address and against the account, so neither one
    address trying many accounts nor many addresses trying one account gets far."""
    now = time.monotonic()
    with _failures_lock:
        waits = [WINDOW - (now - q[0]) for q in (_recent(k, now) for k in keys) if len(q) >= MAX_FAILURES]
    if waits:
        raise HTTPException(429, "Too many failed sign-ins. Try again in a few minutes.",
                            headers={"Retry-After": str(int(max(waits)) + 1)})


def _count_failure(*keys: str) -> None:
    now = time.monotonic()
    with _failures_lock:
        for key in keys:
            q = _recent(key, now)
            q.append(now)
            _failures[key] = q
            _failures.move_to_end(key)
        while len(_failures) > MAX_KEYS:
            _failures.popitem(last=False)


@router.post("/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    if get_settings().auth_provider != "local":
        raise HTTPException(400, "This deployment signs in through Amazon Cognito")
    ip = client_ip(request) or "unknown"
    keys = (f"ip:{ip}", f"user:{body.email.lower().strip()}")
    _check_limit(*keys)
    user = authenticate(db, body.email, body.password)
    if user is None:
        _count_failure(*keys)
        audit.record(db, actor=body.email.lower()[:200], role="anonymous", action="auth.login_failed",
                     resource_type="session", outcome="denied", ip=ip)
        raise HTTPException(401, "Invalid email or password")
    audit.record(db, actor=user.email, role=user.role, action="auth.login", resource_type="session", ip=ip)
    return {"access_token": issue_token(user), "token_type": "bearer",
            "user": {"email": user.email, "name": user.name, "role": user.role}}


@router.get("/me")
def me(user: Principal = Depends(current_user)):
    return {"email": user.email, "name": user.name, "role": user.role,
            "now": clock.now(), "demo": get_settings().seed_demo_data and not get_settings().is_production,
            "permissions": sorted(p for p, roles in PERMISSIONS.items() if user.role in roles)}


@router.get("/demo-users")
def demo_users():
    """Demo accounts for the local login screen. Disabled in production."""
    settings = get_settings()
    if settings.is_production or settings.auth_provider != "local" or not settings.seed_demo_data:
        return []
    from app.bank.seed import DEMO_PASSWORD, DEMO_USERS

    return [{"email": e, "name": n, "role": r, "password": DEMO_PASSWORD} for e, n, r in DEMO_USERS]
