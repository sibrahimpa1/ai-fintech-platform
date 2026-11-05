"""Login (local provider) and the current user."""

from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.security import audit
from app.security.auth import PERMISSIONS, Principal, authenticate, client_ip, current_user, issue_token

router = APIRouter(prefix="/api/auth", tags=["auth"])

_attempts: dict[str, deque] = defaultdict(deque)
MAX_ATTEMPTS, WINDOW = 10, 300  # per IP per 5 minutes


class LoginIn(BaseModel):
    email: str
    password: str


def _rate_limit(ip: str) -> None:
    q = _attempts[ip]
    now = time.time()
    while q and now - q[0] > WINDOW:
        q.popleft()
    if len(q) >= MAX_ATTEMPTS:
        raise HTTPException(429, "Too many login attempts, try again in a few minutes")
    q.append(now)


@router.post("/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    if get_settings().auth_provider != "local":
        raise HTTPException(400, "This deployment signs in through Amazon Cognito")
    ip = client_ip(request) or "unknown"
    _rate_limit(ip)
    user = authenticate(db, body.email, body.password)
    if user is None:
        audit.record(db, actor=body.email.lower()[:200], role="anonymous", action="auth.login_failed",
                     resource_type="session", outcome="denied", ip=ip)
        raise HTTPException(401, "Invalid email or password")
    audit.record(db, actor=user.email, role=user.role, action="auth.login", resource_type="session", ip=ip)
    return {"access_token": issue_token(user), "token_type": "bearer",
            "user": {"email": user.email, "name": user.name, "role": user.role}}


@router.get("/me")
def me(user: Principal = Depends(current_user)):
    return {"email": user.email, "name": user.name, "role": user.role,
            "permissions": sorted(p for p, roles in PERMISSIONS.items() if user.role in roles)}


@router.get("/demo-users")
def demo_users():
    """Demo accounts for the local login screen. Disabled in production."""
    settings = get_settings()
    if settings.is_production or settings.auth_provider != "local" or not settings.seed_demo_data:
        return []
    from app.bank.seed import DEMO_PASSWORD, DEMO_USERS

    return [{"email": e, "name": n, "role": r, "password": DEMO_PASSWORD} for e, n, r in DEMO_USERS]
