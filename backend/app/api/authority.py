"""Who may sign what, and temporary delegation."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import authority, clock
from app.db import get_db
from app.models import AuthorityGrant, User
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api/authority", tags=["authority"])


def _grant(g: AuthorityGrant, names: dict[str, str], parents: dict[str, AuthorityGrant]) -> dict:
    parent = parents.get(g.parent_id) if g.parent_id else None
    return {"id": g.id, "user_email": g.user_email, "user_name": names.get(g.user_email, g.user_email),
            "authority": g.authority, "label": authority.LABELS[g.authority], "limit": g.limit, "reason": g.reason,
            "from": names.get(parent.user_email, parent.user_email) if parent else None,
            "from_email": parent.user_email if parent else None, "expires_at": g.expires_at}


@router.get("")
def overview(db: Session = Depends(get_db), user: Principal = Depends(require("workflows:read"))):
    users = db.execute(select(User).where(User.active.is_(True)).order_by(User.name)).scalars().all()
    names, now = {u.email: u.name for u in users}, clock.now()
    grants = [g for g in db.execute(select(AuthorityGrant).order_by(AuthorityGrant.authority, AuthorityGrant.user_email))
              .scalars() if authority.active(g, now)]
    live = {g.id: g for g in grants}
    grants = [g for g in grants if g.parent_id is None or g.parent_id in live]
    return {"grants": [_grant(g, names, live) for g in grants], "labels": authority.LABELS,
            "signers": [{"email": u.email, "name": u.name} for u in users if u.role in authority.SIGNING_ROLES],
            "max_days": authority.MAX_DELEGATION_BUSINESS_DAYS}


class DelegateIn(BaseModel):
    grant_id: str = Field(max_length=12)
    to_email: str = Field(max_length=200)
    days: int = Field(ge=1, le=60)
    limit: float | None = Field(default=None, gt=0)
    reason: str = Field(min_length=3, max_length=300)


class LimitIn(BaseModel):
    user_email: str = Field(max_length=200)
    authority: str = Field(max_length=40)
    limit: float | None = Field(default=None, gt=0)


def _change(db: Session, user: Principal, request: Request, action: str, fn, *args) -> dict:
    with audit.serialized(db):
        try:
            g = fn(db, user, *args)
        except authority.GrantError as exc:
            db.rollback()
            raise HTTPException(422, str(exc)) from exc
        audit.record(db, actor=user.email, role=user.role, action=action, resource_type="authority_grant",
                     resource_id=g.id, ip=client_ip(request),
                     details={"user": g.user_email, "authority": g.authority, "limit": g.limit,
                              "expires_at": g.expires_at, "reason": g.reason})
    return {"id": g.id, "expires_at": g.expires_at}


@router.post("/delegations", status_code=201)
def delegate(body: DelegateIn, request: Request, db: Session = Depends(get_db),
             user: Principal = Depends(require("approvals:decide"))):
    return _change(db, user, request, "authority.delegated", authority.delegate, body.grant_id, body.to_email, body.days,
                   body.limit, body.reason)


@router.delete("/delegations/{grant_id}")
def revoke(grant_id: str, request: Request, db: Session = Depends(get_db),
           user: Principal = Depends(require("approvals:decide"))):
    return _change(db, user, request, "authority.delegation_ended", authority.revoke, grant_id)


@router.put("/grants")
def set_limit(body: LimitIn, request: Request, db: Session = Depends(get_db),
              user: Principal = Depends(require("authority:manage"))):
    return _change(db, user, request, "authority.limit_set", authority.set_limit, body.user_email, body.authority,
                   body.limit)
