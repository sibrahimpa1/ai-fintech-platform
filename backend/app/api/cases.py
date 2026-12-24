"""The work queue: every case in one list, whether or not anyone has started it."""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app import authority, clock, lending, networks
from app.bank import service
from app.config import get_settings
from app.db import get_db
from app.models import Approval, FraudAlert, Invoice, LoanApplication, Transaction, Vendor, WorkflowRun
from app.security.auth import Principal, require
from app.workflows import engine
from app.workflows.history import settled

router = APIRouter(prefix="/api", tags=["cases"])

DONE = ("completed", "rejected")


def _alert_due(alert: FraudAlert):
    """AML procedures section 7: 2 business days for high priority, 5 otherwise."""
    return clock.add_business_days(clock.aware(alert.created_at),
                                   2 if alert.score >= get_settings().fraud_block_score else 5)


def _new(kind: str, subject: str, title: str, amount: float | None, detail: str, risk: str, due, opened) -> dict:
    return {"kind": kind, "subject_id": subject, "title": title, "amount": amount, "detail": detail, "status": "new",
            "risk": risk, "due": due, "opened": opened, "run_id": None, "approval_id": None, "waiting_on": None,
            "can_sign": False, "signatures": None}


def _unstarted(db: Session) -> list[dict]:
    taken = set(db.execute(select(WorkflowRun.case_key).where(WorkflowRun.case_key.is_not(None))).scalars())
    free = lambda kind, subject: engine.case_key(kind, subject) not in taken  # noqa: E731
    rows = []
    for a in db.execute(select(LoanApplication).where(LoanApplication.status == "submitted")
                        .options(selectinload(LoanApplication.customer))).scalars():
        if free("loan_review", a.id):
            opened = clock.aware(datetime.fromisoformat(a.submitted_at))
            rows.append(_new("loan_review", a.id, a.customer.name, a.amount, f"{a.purpose}, {a.term_months} months", "low",
                             opened + timedelta(days=30), opened))
    for i in db.execute(select(Invoice).where(Invoice.status == "received")
                        .options(selectinload(Invoice.vendor))).scalars():
        if free("vendor_payment", i.id):
            rows.append(_new("vendor_payment", i.id, i.vendor.name, i.amount, i.invoice_number, "low",
                             clock.aware(datetime.fromisoformat(i.due_date)),
                             clock.aware(datetime.fromisoformat(i.invoice_date))))
    for a in db.execute(select(FraudAlert).where(FraudAlert.status == "open")
                        .options(selectinload(FraudAlert.transaction))).scalars():
        if free("aml_triage", a.id):
            t = a.transaction
            rows.append(_new("aml_triage", a.id, f"{t.merchant}, {t.country}", abs(t.amount),
                             f"{a.customer_id}, score {a.score:.2f}",
                             "high" if a.score >= get_settings().fraud_block_score else "medium", _alert_due(a),
                             clock.aware(a.created_at)))
    for n in networks.detect(db):
        if n["score"] >= networks.REPORT_SCORE and free("network_case", n["id"]):
            rows.append(_new("network_case", n["id"], f"{len(n['members'])} linked customers", n["moved"],
                             f"Score {n['score']}", "high" if n["score"] >= 70 else "medium", None, None))
    return rows


def _started(db: Session, user: Principal) -> list[dict]:
    signer, waiting = authority.Signer(db, user), {}
    alert_amounts = dict(db.execute(select(FraudAlert.id, Transaction.amount).join(
        Transaction, Transaction.id == FraudAlert.transaction_id)).all())
    rows = []
    for r in db.execute(select(WorkflowRun).where(WorkflowRun.status != "expired").options(
            selectinload(WorkflowRun.approvals).selectinload(Approval.signatures))).scalars():
        approval = next(iter(r.approvals), None)
        pending = approval is not None and approval.status == "pending"
        need = authority.stage_authority(approval) if pending else None
        if need and need not in waiting:
            waiting[need] = authority.LABELS[need]
        name, _, rest = r.title.partition(": ")
        amount = approval.amount if approval is not None else (r.result or {}).get("amount")
        if r.workflow == "aml_triage" and r.subject_id in alert_amounts:
            amount = abs(alert_amounts[r.subject_id])
        rows.append({
            "kind": r.workflow, "subject_id": r.subject_id, "title": name if rest else r.title, "amount": amount,
            "detail": (approval.reasons[0] if approval.reasons else approval.action) if pending else (r.summary or rest),
            "status": r.status, "risk": r.risk_level, "due": approval.expires_at if pending else None,
            "opened": r.created_at, "updated": r.updated_at, "run_id": r.id,
            "approval_id": approval.id if pending else None, "waiting_on": waiting.get(need),
            "can_sign": pending and signer.check(approval).ok,
            "signatures": [authority.current_stage(approval), len(approval.stages or [None])] if pending else None})
    return rows


@router.get("/cases")
def cases(view: str = Query("open", pattern="^(open|mine|done)$"),
          kind: str | None = Query(None, pattern="^(loan_review|vendor_payment|aml_triage|network_case)$"),
          q: str | None = Query(None, max_length=80), limit: int = Query(200, ge=1, le=500),
          db: Session = Depends(get_db), user: Principal = Depends(require("workflows:read"))):
    rows = _unstarted(db) + _started(db, user)
    if q:
        needle = q.lower().strip()
        rows = [r for r in rows if needle in f"{r['subject_id']} {r['title']} {r['detail']}".lower()]
    views = {"open": lambda r: r["status"] not in DONE, "mine": lambda r: r["can_sign"],
             "done": lambda r: r["status"] in DONE}
    counts = {name: sum(1 for r in rows if test(r) and (not kind or r["kind"] == kind)) for name, test in views.items()}
    rows = [r for r in rows if views[view](r)]
    kinds = {k: sum(1 for r in rows if r["kind"] == k) for k in engine.TITLES}
    rows = [r for r in rows if not kind or r["kind"] == kind]
    if view == "done":
        rows.sort(key=lambda r: clock.aware(r["updated"]), reverse=True)
    else:  # what this person can act on, then what is stuck, then by deadline
        far = clock.now() + timedelta(days=365)
        order = {"failed": 1, "awaiting_approval": 2, "running": 2}
        rows.sort(key=lambda r: (0 if r["can_sign"] else order.get(r["status"], 3), {"high": 0, "medium": 1}.get(r["risk"], 2),
                                 clock.aware(r["due"]) if r["due"] else far, r["subject_id"]))
    return {"rows": rows[:limit], "total": len(rows), "counts": counts, "kinds": kinds, "now": clock.now()}


@router.get("/cases/{kind}/{subject_id}")
def case_facts(kind: str, subject_id: str, db: Session = Depends(get_db),
               user: Principal = Depends(require("workflows:read"))):
    """The record behind a case, before or after it was started."""
    run = db.execute(select(WorkflowRun).where(WorkflowRun.workflow == kind, WorkflowRun.subject_id == subject_id)
                     .order_by(WorkflowRun.created_at.desc()).limit(1)).scalar_one_or_none()
    facts: list[tuple[str, str]] = []
    customer_id = None
    if kind == "loan_review" and (a := db.get(LoanApplication, subject_id)):
        c, customer_id = a.customer, a.customer_id
        facts = [("Applicant", c.name), ("Amount", f"${a.amount:,.0f}"), ("Term", f"{a.term_months} months"),
                 ("Purpose", a.purpose), ("Credit score", str(c.credit_score)), ("Submitted", a.submitted_at)]
        title, amount = c.name, a.amount
    elif kind == "vendor_payment" and (i := db.get(Invoice, subject_id)):
        v = db.get(Vendor, i.vendor_id)
        facts = [("Vendor", f"{v.name} ({v.id})"), ("Invoice", i.invoice_number), ("Amount", f"${i.amount:,.2f}"),
                 ("Purchase order", i.po_id or "None"), ("Invoice date", i.invoice_date), ("Due", i.due_date),
                 ("Bank account", f"ends {v.bank_account_last4}")]
        title, amount = v.name, i.amount
    elif kind == "aml_triage" and (al := db.get(FraudAlert, subject_id)):
        t, customer_id = al.transaction, al.customer_id
        facts = [("Customer", al.customer_id), ("Transaction", t.id), ("Merchant", f"{t.merchant} ({t.country})"),
                 ("Amount", f"${abs(t.amount):,.2f}"), ("Score", f"{al.score:.2f}"),
                 ("Raised", clock.aware(al.created_at).date().isoformat())]
        title, amount = f"{t.merchant}, {t.country}", abs(t.amount)
    elif kind == "network_case" and (n := next((n for n in networks.detect(db) if n["id"] == subject_id), None)):
        facts = [("Members", str(len(n["members"]))), ("Score", str(n["score"])), ("Moved", f"${n['moved']:,.2f}")]
        title, amount = f"{len(n['members'])} linked customers", n["moved"]
    elif run is not None:
        title, amount = run.title, None
    else:
        raise HTTPException(404, "case not found")
    return {"kind": kind, "subject_id": subject_id, "title": title, "amount": amount, "customer_id": customer_id,
            "facts": [{"label": k, "value": v} for k, v in facts],
            "run_id": run.id if run is not None and run.case_key is not None else None,
            "settled": settled(db, kind, subject_id) if run is None or run.case_key is None else None,
            "previous": run.summary if run is not None and run.case_key is None else None}


class LoanSimIn(BaseModel):
    amount: float | None = Field(default=None, ge=500, le=100_000)
    term_months: int | None = Field(default=None, ge=6, le=84)


@router.post("/loans/{application_id}/simulate")
def simulate_loan(application_id: str, body: LoanSimIn, db: Session = Depends(get_db),
                  user: Principal = Depends(require("workflows:read"))):
    """Policy checks, stress grid and best offer for any amount and term. Changes nothing."""
    application = db.get(LoanApplication, application_id)
    if application is None:
        raise service.NotFound("application not found")
    return lending.simulate(db, application, body.amount, body.term_months)
