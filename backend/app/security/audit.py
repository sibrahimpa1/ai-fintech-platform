"""Tamper-evident audit log.

Each event stores the hash of the previous event, and its own hash is
sha256(prev_hash || canonical_json(event)). Changing, deleting or reordering a row breaks
every hash after it, which `verify_chain` detects. Rows are only ever inserted (the API has
no update or delete route for them).

A hash chain alone cannot show that its newest rows were cut off, or that someone with
database access recomputed every hash. So the head (sequence number + hash) is also signed
with a key the database does not hold and stored as the anchor, in the same transaction as the
event. What this does not cover: restoring the whole database, anchor included, to an older
backup. That needs a copy outside the database.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.clock import aware
from app.models import AuditEvent, PlatformMeta, utcnow
from app.security.secrets import derive_key

GENESIS = "0" * 64
ANCHOR = "audit_anchor"
_lock = threading.RLock()


@contextmanager
def serialized(db: Session):
    """Hold the audit writer lock across a transaction that changes data and records it.

    Take it before the first write. Otherwise one thread can hold the database's write lock
    while waiting for this one, and another the reverse."""
    with _lock:
        if db.get_bind().dialect.name == "postgresql":
            # Serializes writers across processes and containers until the transaction ends.
            db.execute(text("SELECT pg_advisory_xact_lock(724001)"))
        yield


def _sign(seq: int, head: str) -> str:
    return hmac.new(derive_key("audit-anchor"), f"{seq}:{head}".encode(), hashlib.sha256).hexdigest()


def _canonical(seq: int, ts: datetime, actor: str, role: str, action: str, resource_type: str,
               resource_id: str | None, outcome: str, details: dict, ip: str | None = None, v: int = 1) -> str:
    extra = {"ip": ip, "v": v} if v >= 2 else {}
    return json.dumps(
        extra | {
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
    with serialized(db):
        last = db.execute(select(AuditEvent).order_by(AuditEvent.seq.desc()).limit(1)).scalar_one_or_none()
        seq = (last.seq + 1) if last else 1
        prev_hash = last.hash if last else GENESIS
        ts = utcnow()
        canonical = _canonical(seq, ts, actor, role, action, resource_type, resource_id, outcome, details, ip, 2)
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
            v=2,
        )
        db.add(event)
        anchor = db.get(PlatformMeta, ANCHOR, populate_existing=True)
        head = {"seq": seq, "hash": event.hash, "mac": _sign(seq, event.hash)}
        if anchor is not None:
            anchor.value = head
        elif last is None or (last.v or 1) == 1:  # first event, or a log from before anchors
            db.add(PlatformMeta(key=ANCHOR, value=head))
        # Otherwise the anchor was removed. Leave it missing so that verification reports it.
        if commit:
            db.commit()
        else:
            db.flush()
    return event


def verify_chain(db: Session) -> dict[str, Any]:
    prev_hash = GENESIS
    expected_seq = 1
    checked = 0
    anchored = False
    for event in db.execute(select(AuditEvent).order_by(AuditEvent.seq)).scalars().yield_per(500):
        canonical = _canonical(event.seq, aware(event.ts),
                               event.actor, event.role, event.action, event.resource_type,
                               event.resource_id, event.outcome, event.details, event.ip, event.v or 1)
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
        anchored |= (event.v or 1) >= 2
    anchor = db.get(PlatformMeta, ANCHOR, populate_existing=True)
    if anchor is not None:
        a = anchor.value
        if not hmac.compare_digest(a.get("mac", ""), _sign(a["seq"], a["hash"])):
            return {"valid": False, "checked": checked, "broken_at": a["seq"], "problem": "anchor signature is not ours"}
        if a["seq"] > checked:
            return {"valid": False, "checked": checked, "broken_at": checked + 1,
                    "problem": f"{a['seq'] - checked} newest events are missing"}
        if (a["seq"], a["hash"]) != (checked, prev_hash):
            return {"valid": False, "checked": checked, "broken_at": checked,
                    "problem": "the chain head does not match the signed anchor"}
    elif anchored:
        return {"valid": False, "checked": checked, "broken_at": checked, "problem": "the signed anchor is missing"}
    return {"valid": True, "checked": checked, "head_hash": prev_hash}


def count(db: Session) -> int:
    return db.execute(select(func.count()).select_from(AuditEvent)).scalar_one()
