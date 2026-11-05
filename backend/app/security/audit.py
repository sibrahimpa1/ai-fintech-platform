"""Tamper-evident audit log.

Each event stores the hash of the previous event, and its own hash is
sha256(prev_hash || canonical_json(event)). Changing, deleting or reordering any row breaks
every hash after it, which `verify_chain` detects. Rows are only ever inserted (the API has
no update or delete route for them). On AWS the same events are exported to an S3 bucket
with Object Lock (WORM), so even a database administrator cannot rewrite history unnoticed.
"""

from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models import AuditEvent, utcnow

GENESIS = "0" * 64
_lock = threading.Lock()


def _canonical(seq: int, ts: datetime, actor: str, role: str, action: str, resource_type: str,
               resource_id: str | None, outcome: str, details: dict) -> str:
    return json.dumps(
        {
            "seq": seq,
            "ts": ts.astimezone(timezone.utc).replace(tzinfo=None).isoformat(timespec="microseconds"),
            "actor": actor,
            "role": role,
            "action": action,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "outcome": outcome,
            "details": details,
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )


def _hash(prev_hash: str, canonical: str) -> str:
    return hashlib.sha256((prev_hash + canonical).encode()).hexdigest()


def record(
    db: Session,
    *,
    actor: str,
    role: str,
    action: str,
    resource_type: str,
    resource_id: str | None = None,
    details: dict[str, Any] | None = None,
    outcome: str = "success",
    ip: str | None = None,
    commit: bool = True,
) -> AuditEvent:
    details = json.loads(json.dumps(details or {}, default=str))
    with _lock:
        if db.get_bind().dialect.name == "postgresql":
            # Serialize writers across processes/containers for the duration of the transaction.
            db.execute(text("SELECT pg_advisory_xact_lock(724001)"))
        last = db.execute(select(AuditEvent).order_by(AuditEvent.seq.desc()).limit(1)).scalar_one_or_none()
        seq = (last.seq + 1) if last else 1
        prev_hash = last.hash if last else GENESIS
        ts = utcnow()
        canonical = _canonical(seq, ts, actor, role, action, resource_type, resource_id, outcome, details)
        event = AuditEvent(
            seq=seq,
            ts=ts,
            actor=actor,
            role=role,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome=outcome,
            details=details,
            ip=ip,
            prev_hash=prev_hash,
            hash=_hash(prev_hash, canonical),
        )
        db.add(event)
        if commit:
            db.commit()
        else:
            db.flush()
    return event


def verify_chain(db: Session) -> dict[str, Any]:
    prev_hash = GENESIS
    expected_seq = 1
    checked = 0
    for event in db.execute(select(AuditEvent).order_by(AuditEvent.seq)).scalars():
        canonical = _canonical(event.seq, event.ts if event.ts.tzinfo else event.ts.replace(tzinfo=timezone.utc),
                               event.actor, event.role, event.action, event.resource_type,
                               event.resource_id, event.outcome, event.details)
        problem = None
        if event.seq != expected_seq:
            problem = f"gap in sequence: expected {expected_seq}, found {event.seq}"
        elif event.prev_hash != prev_hash:
            problem = "prev_hash does not match the previous event"
        elif event.hash != _hash(prev_hash, canonical):
            problem = "event content does not match its hash"
        if problem:
            return {"valid": False, "checked": checked, "broken_at": event.seq, "problem": problem}
        prev_hash = event.hash
        expected_seq += 1
        checked += 1
    return {"valid": True, "checked": checked, "head_hash": prev_hash}


def count(db: Session) -> int:
    return db.execute(select(func.count()).select_from(AuditEvent)).scalar_one()
