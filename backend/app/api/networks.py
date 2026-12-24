"""Customer networks, the links an analyst has ruled out, and account holds."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import authority, clock, networks
from app.db import get_db
from app.models import AccountHold, NetworkExclusion
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api", tags=["networks"])


def _exclusion(e: NetworkExclusion) -> dict:
    return {"id": e.id, "ref": e.ref, "label": e.label, "reason": e.reason, "created_by": e.created_by,
            "created_at": e.created_at}


@router.get("/networks")
def list_networks(db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    return {"networks": networks.detect(db), "report_score": networks.REPORT_SCORE,
            "exclusions": [_exclusion(e) for e in networks.exclusions(db).values()]}


@router.get("/networks/{network_id}/replay")
def replay_network(network_id: str, db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    """The score after each event, when it was first high enough for a case, and what moved after that."""
    found = networks.replay(db, network_id)
    if found is None:
        raise HTTPException(404, "network not found")
    return found


class ExcludeIn(BaseModel):
    ref: str = Field(pattern=r"^(device|phone|address|transfer|customer):[A-Za-z0-9:-]{1,60}$")
    reason: str = Field(min_length=3, max_length=300)


@router.post("/networks/exclusions", status_code=201)
def exclude(body: ExcludeIn, request: Request, db: Session = Depends(get_db),
            user: Principal = Depends(require("workflows:start"))):
    """Rule out a link or a person as innocent. Reversible; networks are recomputed without it."""
    found = networks.detect(db)
    labels = {x["ref"]: x["label"] for n in found for x in n["links"]}
    labels |= {f"customer:{m['id']}": m["name"] for n in found for m in n["members"]}
    if body.ref not in labels:
        raise HTTPException(404, "This link is not part of any network")
    with audit.serialized(db):
        if body.ref in networks.exclusions(db):
            db.rollback()
            raise HTTPException(409, "Already excluded")
        row = NetworkExclusion(ref=body.ref, label=labels[body.ref], reason=body.reason.strip(), created_by=user.email)
        db.add(row)
        db.flush()
        audit.record(db, actor=user.email, role=user.role, action="network.link_excluded", resource_type="network_link",
                     resource_id=body.ref, ip=client_ip(request), details={"reason": row.reason})
    return _exclusion(row)


@router.delete("/networks/exclusions/{exclusion_id}")
def restore(exclusion_id: str, request: Request, db: Session = Depends(get_db),
            user: Principal = Depends(require("workflows:start"))):
    with audit.serialized(db):
        row = db.get(NetworkExclusion, exclusion_id)
        if row is None or row.removed_at is not None:
            db.rollback()
            raise HTTPException(404, "exclusion not found")
        row.removed_at, row.removed_by = clock.now(), user.email
        audit.record(db, actor=user.email, role=user.role, action="network.link_restored", resource_type="network_link",
                     resource_id=row.ref, ip=client_ip(request))
    return {"restored": row.ref}


class ReleaseIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


@router.get("/holds")
def holds(db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    return [{"id": h.id, "account_id": h.account_id, "reason": h.reason, "placed_at": h.placed_at, "run_id": h.run_id}
            for h in db.execute(select(AccountHold).where(AccountHold.released_at.is_(None))
                                .order_by(AccountHold.id)).scalars()]


@router.post("/holds/{hold_id}/release")
def release(hold_id: int, body: ReleaseIn, request: Request, db: Session = Depends(get_db),
            user: Principal = Depends(require("approvals:decide"))):
    if not any(g.authority == "bsa_officer" for g, _ in authority.Signer(db, user).grants):
        raise HTTPException(403, "Needs the BSA Officer")
    with audit.serialized(db):
        hold = db.get(AccountHold, hold_id, populate_existing=True)
        if hold is None or hold.released_at is not None:
            db.rollback()
            raise HTTPException(404, "hold not found")
        hold.released_at, hold.released_by = clock.now(), user.email
        audit.record(db, actor=user.email, role=user.role, action="account.hold_released", resource_type="account",
                     resource_id=hold.account_id, ip=client_ip(request), details={"reason": body.reason})
    return {"released": hold.account_id}
