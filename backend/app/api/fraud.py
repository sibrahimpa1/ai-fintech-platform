"""Fraud alerts, real-time transaction scoring, and the customer 360 view."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app import networks
from app.bank import service
from app.db import get_db
from app.fraud.model import describe
from app.models import Account, AccountHold, Customer, FraudAlert, LoanApplication, WorkflowRun
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api", tags=["fraud", "customers"])


def _alert(a: FraudAlert) -> dict:
    t = a.transaction
    return {"id": a.id, "score": a.score, "status": a.status, "customer_id": a.customer_id,
            "workflow_run_id": a.workflow_run_id, "created_at": a.created_at,
            "contributions": [c | {"text": describe(c) if c["feature"] != "structuring" else c["label"]}
                              for c in a.contributions],
            "transaction": {"id": t.id, "ts": t.ts, "amount": abs(t.amount), "merchant": t.merchant,
                            "category": t.category, "channel": t.channel, "country": t.country,
                            "new_device": t.new_device, "direction": t.direction}}


@router.get("/fraud/alerts")
def alerts(status: str | None = None, min_score: float = 0.0, limit: int = Query(100, ge=1, le=300), db: Session = Depends(get_db),
           user: Principal = Depends(require("fraud:read"))):
    q = select(FraudAlert).where(FraudAlert.score >= min_score).order_by(FraudAlert.created_at.desc())
    if status:
        q = q.where(FraudAlert.status == status)
    return [_alert(a) for a in db.execute(q.limit(limit)).scalars()]


@router.get("/fraud/alerts/{alert_id}")
def alert(alert_id: str, db: Session = Depends(get_db), user: Principal = Depends(require("fraud:read"))):
    a = db.get(FraudAlert, alert_id)
    if a is None:
        raise HTTPException(404, "alert not found")
    return _alert(a)


class TxnIn(BaseModel):
    account_id: str = Field(max_length=14)
    amount: float = Field(gt=0, lt=1_000_000)
    merchant: str = Field(min_length=2, max_length=120)
    category: str = Field(default="shopping", max_length=40)
    channel: str = Field(default="online", pattern="^(online|card_present|atm)$")
    country: str = Field(default="US", pattern="^[A-Z]{2}$")
    new_device: bool = False
    ts: datetime | None = None


@router.post("/transactions", status_code=201)
def ingest(body: TxnIn, request: Request, idempotency_key: str | None = Header(default=None, max_length=80),
           db: Session = Depends(get_db),
           user: Principal = Depends(require("workflows:start"))):
    """Ingest a card transaction and score it in real time (the processor webhook in production)."""
    if db.get(Account, body.account_id) is None:
        raise HTTPException(404, "account not found")
    txn, result, alert_row = service.ingest_transaction(db, body.model_dump(), idempotency_key)
    if (txn.account_id, txn.amount, txn.merchant) != (body.account_id, body.amount, body.merchant):
        raise HTTPException(422, "this Idempotency-Key was already used for a different transaction")
    audit.record(db, actor=user.email, role=user.role, action="transaction.scored", resource_type="transaction",
                 resource_id=txn.id, ip=client_ip(request),
                 details={"score": result["score"], "alert": alert_row.id if alert_row else None})
    return {"transaction_id": txn.id, "score": result["score"], "alert_id": alert_row.id if alert_row else None,
            "base_log_odds": result["base_log_odds"], "decision": result["decision"], "on_hold": result["on_hold"],
            "policy_version": result["policy_version"],
            "contributions": [c | {"text": describe(c)} for c in result["contributions"]]}


@router.get("/fraud/model")
def model_info(user: Principal = Depends(require("fraud:read"))):
    from app.fraud.model import load, metrics

    m = load()
    return {"version": m.version, "alert_threshold": m.alert_threshold, "metrics": metrics()}


@router.get("/customers")
def search_customers(q: str = Query("", max_length=80), limit: int = Query(50, ge=1, le=200),
                     db: Session = Depends(get_db), user: Principal = Depends(require("customers:read"))):
    """By name or id. Returns nothing that needs masking; opening a customer is what gets audited."""
    query = select(Customer).order_by(Customer.id)
    if q.strip():
        query = query.where(or_(Customer.name.contains(q.strip(), autoescape=True),
                                Customer.id.contains(q.strip().upper(), autoescape=True)))
    rows = db.execute(query.limit(limit)).scalars().all()
    ids = [c.id for c in rows]
    alerts_ = dict(db.execute(select(FraudAlert.customer_id, func.count()).where(
        FraudAlert.customer_id.in_(ids), FraudAlert.status.in_(("open", "in_review"))).group_by(FraudAlert.customer_id)).all())
    return [{"id": c.id, "name": c.name, "state": c.state, "risk_rating": c.risk_rating,
             "customer_since": c.customer_since, "open_alerts": alerts_.get(c.id, 0)} for c in rows]


@router.get("/customers/{customer_id}")
def customer_360(customer_id: str, request: Request, db: Session = Depends(get_db),
                 user: Principal = Depends(require("customers:read"))):
    try:
        profile = service.customer_profile(db, customer_id)
    except KeyError as exc:
        raise HTTPException(404, "customer not found") from exc
    audit.record(db, actor=user.email, role=user.role, action="customer.viewed", resource_type="customer",
                 resource_id=customer_id, ip=client_ip(request))
    txns = service.transactions(db, customer_id, days=90)
    alerts_ = db.execute(select(FraudAlert).where(FraudAlert.customer_id == customer_id)
                         .order_by(FraudAlert.created_at.desc(), FraudAlert.id.desc())).scalars()
    loan_ids = {a.id for a in db.execute(select(LoanApplication).where(LoanApplication.customer_id == customer_id)).scalars()}
    alert_list = list(alerts_)
    alert_ids = {a.id for a in alert_list}
    related = db.execute(select(WorkflowRun).where(WorkflowRun.subject_id.in_(loan_ids | alert_ids))
                         .order_by(WorkflowRun.created_at.desc(), WorkflowRun.subject_id.desc(), WorkflowRun.id.desc())).scalars().all()
    found = networks.network_of(db, customer_id)
    network = {"id": found["id"], "score": found["score"], "members": len(found["members"])} if found else None
    holds = db.execute(select(AccountHold).where(AccountHold.released_at.is_(None), AccountHold.account_id.in_(
        [a["id"] for a in profile["accounts"]])).order_by(AccountHold.id)).scalars()
    return {
        "profile": profile,
        "cashflow": service.cashflow_summary(db, customer_id),
        "transactions": [{"id": t.id, "ts": t.ts, "amount": t.amount, "direction": t.direction, "merchant": t.merchant,
                          "category": t.category, "channel": t.channel, "country": t.country,
                          "fraud_score": t.fraud_score} for t in txns[:150]],
        "alerts": [_alert(a) for a in alert_list],
        "network": network,
        "holds": [{"id": h.id, "account_id": h.account_id, "reason": h.reason, "placed_at": h.placed_at} for h in holds],
        "workflows": [{"id": r.id, "workflow": r.workflow, "subject_id": r.subject_id, "title": r.title, "status": r.status,
                       "created_at": r.created_at, "summary": r.summary} for r in related],
    }
