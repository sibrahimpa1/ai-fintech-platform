"""Audit log: read-only listing and chain verification (admin and auditor roles)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AuditEvent
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api/audit", tags=["audit"])


@router.get("")
def list_events(action: str | None = None, actor: str | None = None, resource_id: str | None = None,
                q: str | None = Query(None, max_length=100), before: int | None = None,
                limit: int = Query(100, ge=1, le=500),
                db: Session = Depends(get_db), user: Principal = Depends(require("audit:read"))):
    query = select(AuditEvent).order_by(AuditEvent.seq.desc())
    if action:
        query = query.where(AuditEvent.action.startswith(action))
    if actor:
        query = query.where(AuditEvent.actor == actor)
    if resource_id:
        query = query.where(AuditEvent.resource_id == resource_id)
    if q:
        query = query.where(or_(*(col.contains(q, autoescape=True) for col in
                                  (AuditEvent.action, AuditEvent.actor, AuditEvent.resource_id))))
    if before:
        query = query.where(AuditEvent.seq < before)
    rows = db.execute(query.limit(limit)).scalars().all()
    actions = db.execute(select(AuditEvent.action, func.count()).group_by(AuditEvent.action)).all()
    return {
        "events": [{"seq": e.seq, "ts": e.ts, "actor": e.actor, "role": e.role, "action": e.action,
                    "resource_type": e.resource_type, "resource_id": e.resource_id, "outcome": e.outcome,
                    "details": e.details, "ip": e.ip, "prev_hash": e.prev_hash, "hash": e.hash} for e in rows],
        "total": audit.count(db),
        "actions": sorted(({"action": a, "count": c} for a, c in actions), key=lambda d: -d["count"]),
    }


@router.get("/verify")
def verify(request: Request, db: Session = Depends(get_db), user: Principal = Depends(require("audit:read"))):
    result = audit.verify_chain(db)
    audit.record(db, actor=user.email, role=user.role, action="audit.verified", resource_type="audit_log",
                 ip=client_ip(request), outcome="success" if result["valid"] else "error",
                 details={k: v for k, v in result.items() if k != "head_hash"})
    return result
