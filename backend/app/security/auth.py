"""Authentication and role-based access control.

Two identity providers behind one interface:
- `local`: email + password (scrypt hashes) and HS256 JWTs signed by the API. Used for the
  local demo and tests.
- `cognito`: Amazon Cognito user pool. The API verifies RS256 ID tokens against the pool's
  JWKS and reads the role from the `cognito:groups` claim. Used on AWS.

Roles and what they may do:
    analyst   start workflows, ask the assistant, review documents and alerts
    approver  everything an analyst can, plus approve or reject pending actions
    admin     everything, including document upload and user management
    auditor   read-only access to everything, including the full audit log
Segregation of duties is enforced separately: nobody can approve a run they started.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import User
from app.security.secrets import get_key

ROLES = ("analyst", "approver", "admin", "auditor")

PERMISSIONS: dict[str, set[str]] = {
    "documents:read": {"analyst", "approver", "admin", "auditor"},
    "documents:write": {"admin"},
    "assistant:ask": {"analyst", "approver", "admin"},
    "workflows:read": {"analyst", "approver", "admin", "auditor"},
    "workflows:start": {"analyst", "approver", "admin"},
    "approvals:decide": {"approver", "admin"},
    "fraud:read": {"analyst", "approver", "admin", "auditor"},
    "customers:read": {"analyst", "approver", "admin", "auditor"},
    "audit:read": {"admin", "auditor"},
    "metrics:read": {"analyst", "approver", "admin", "auditor"},
}

bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class Principal:
    email: str
    name: str
    role: str

    def can(self, permission: str) -> bool:
        return self.role in PERMISSIONS.get(permission, set())


# ----------------------------------------------------------------- passwords

def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return "scrypt$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(digest).decode()


def verify_password(password: str, stored: str | None) -> bool:
    if not stored or not stored.startswith("scrypt$"):
        return False
    _, salt_b64, digest_b64 = stored.split("$")
    digest = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt_b64), n=2**14, r=8, p=1)
    return hmac.compare_digest(digest, base64.b64decode(digest_b64))


# ----------------------------------------------------------------- local JWTs

def issue_token(user: User) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user.email,
        "name": user.name,
        "role": user.role,
        "iat": now,
        "exp": now + timedelta(minutes=settings.jwt_ttl_minutes),
        "iss": "ledgerline-api",
        "aud": "ledgerline",
    }
    return jwt.encode(payload, get_key("jwt_secret"), algorithm="HS256")


def _decode_local(token: str) -> dict:
    return jwt.decode(token, get_key("jwt_secret"), algorithms=["HS256"], audience="ledgerline",
                      issuer="ledgerline-api")


# ----------------------------------------------------------------- Cognito

@lru_cache
def _jwks_client(url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(url, cache_keys=True)


def _decode_cognito(token: str) -> dict:
    settings = get_settings()
    issuer = f"https://cognito-idp.{settings.aws_region}.amazonaws.com/{settings.cognito_user_pool_id}"
    signing_key = _jwks_client(f"{issuer}/.well-known/jwks.json").get_signing_key_from_jwt(token)
    claims = jwt.decode(token, signing_key.key, algorithms=["RS256"], issuer=issuer,
                        audience=settings.cognito_app_client_id)
    if claims.get("token_use") != "id":
        raise jwt.InvalidTokenError("expected an ID token")
    groups = [g for g in claims.get("cognito:groups", []) if g in ROLES]
    # Highest-privilege group wins if a user is in several.
    for role in ("admin", "approver", "auditor", "analyst"):
        if role in groups:
            claims["role"] = role
            break
    else:
        raise jwt.InvalidTokenError("user is not in any Ledgerline role group")
    claims["sub"] = claims.get("email", claims["sub"])
    return claims


def decode_token(token: str) -> Principal:
    settings = get_settings()
    claims = _decode_cognito(token) if settings.auth_provider == "cognito" else _decode_local(token)
    role = claims.get("role")
    if role not in ROLES:
        raise jwt.InvalidTokenError("unknown role")
    return Principal(email=claims["sub"], name=claims.get("name", claims["sub"]), role=role)


# ----------------------------------------------------------------- dependencies

def current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> Principal:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated",
                            headers={"WWW-Authenticate": "Bearer"})
    try:
        return decode_token(creds.credentials)
    except jwt.PyJWTError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token",
                            headers={"WWW-Authenticate": "Bearer"}) from exc


def require(permission: str):
    def checker(user: Principal = Depends(current_user)) -> Principal:
        if not user.can(permission):
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Role '{user.role}' lacks {permission}")
        return user

    return checker


def authenticate(db: Session, email: str, password: str) -> User | None:
    user = db.execute(select(User).where(User.email == email.lower().strip())).scalar_one_or_none()
    if user and user.active and verify_password(password, user.password_hash):
        return user
    return None


def client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


__all__ = ["Principal", "current_user", "require", "issue_token", "authenticate", "get_db"]
