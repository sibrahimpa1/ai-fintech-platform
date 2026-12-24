"""Fraud decision policy: simulate, propose, approve."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.fraud import policy
from app.models import FraudPolicy
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api/fraud/policy", tags=["fraud"])


class Assumptions(BaseModel):
    review_cost: float = Field(default=policy.DEFAULT_ASSUMPTIONS["review_cost"], ge=0, le=1_000)
    false_block_cost: float = Field(default=policy.DEFAULT_ASSUMPTIONS["false_block_cost"], ge=0, le=10_000)
    reviews_per_day: int = Field(default=policy.DEFAULT_ASSUMPTIONS["reviews_per_day"], ge=0, le=5_000)
    review_catch_rate: float = Field(default=policy.DEFAULT_ASSUMPTIONS["review_catch_rate"], ge=0, le=1)


class SimIn(BaseModel):
    review_threshold: float = Field(gt=0, lt=1)
    block_threshold: float = Field(gt=0, le=1)
    min_review_amount: float = Field(default=0, ge=0, le=100_000)
    assumptions: Assumptions = Assumptions()


class ProposeIn(SimIn):
    note: str = Field(min_length=3, max_length=300)


class SettleIn(BaseModel):
    approve: bool


def _view(p: FraudPolicy, db: Session | None = None, user: Principal | None = None) -> dict:
    out = {k: getattr(p, k) for k in ("version", "status", "review_threshold", "block_threshold", "min_review_amount",
                                      "assumptions", "simulation", "note", "proposed_by", "proposed_at", "activated_at")}
    if p.status == "proposed" and user is not None:
        ok, why = policy.can_decide(db, user, p)
        out |= {"can_sign": ok, "why_not": why, "can_withdraw": p.proposed_by == user.email}
    return out


def _call(fn, *args):
    try:
        return fn(*args)
    except policy.PolicyError as exc:
        raise HTTPException(exc.status, str(exc)) from exc


@router.get("")
def versions(db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    rows = db.execute(select(FraudPolicy).order_by(FraudPolicy.version.desc()).limit(50)).scalars().all()
    return {"active": _view(policy.active(db)), "versions": [_view(p, db, user) for p in rows],
            "defaults": policy.DEFAULT_ASSUMPTIONS}


@router.post("/simulate")
def simulate(body: SimIn, db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    if body.review_threshold >= body.block_threshold:
        raise HTTPException(422, "The review threshold has to be below the block threshold")
    return _call(policy.simulate, db, body.review_threshold, body.block_threshold, body.min_review_amount,
                 body.assumptions.model_dump())


@router.post("", status_code=201)
def propose(body: ProposeIn, request: Request, db: Session = Depends(get_db),
            user: Principal = Depends(require("workflows:start"))):
    p = _call(policy.propose, db, user, body.review_threshold, body.block_threshold, body.min_review_amount,
              body.assumptions.model_dump(), body.note, client_ip(request))
    return _view(p, db, user)


@router.post("/{version}/decision")
def settle(version: int, body: SettleIn, request: Request, db: Session = Depends(get_db),
           user: Principal = Depends(require("approvals:decide"))):
    return _view(_call(policy.settle, db, user, version, body.approve, client_ip(request)))


@router.delete("/{version}")
def withdraw(version: int, request: Request, db: Session = Depends(get_db),
             user: Principal = Depends(require("workflows:start"))):
    return _view(_call(policy.withdraw, db, user, version, client_ip(request)))
