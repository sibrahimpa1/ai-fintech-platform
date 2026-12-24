"""Workflow runs and the approvals inbox."""

from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import authority
from app.db import get_db
from app.models import Approval, FraudAlert, Invoice, LoanApplication, WorkflowRun
from app.security.auth import Principal, client_ip, require
from app.workflows import conditions, engine
from app.workflows.history import _title

router = APIRouter(prefix="/api", tags=["workflows"])


def _approval(a: Approval, signer: authority.Signer | None = None, db: Session | None = None) -> dict:
    out = {"id": a.id, "run_id": a.run_id, "action": a.action, "reasons": a.reasons, "required_role": a.required_role,
           "amount": a.amount, "status": a.status, "requested_by": a.requested_by, "requested_at": a.requested_at,
           "decided_by": a.decided_by, "decided_at": a.decided_at, "comment": a.comment, "expires_at": a.expires_at,
           "workflow": a.run.workflow, "title": a.run.title, "risk_level": a.run.risk_level,
           "conditions": a.conditions or [], "draft": a.draft}
    signed = {s.stage: s for s in a.signatures}
    out["stages"] = [{"authority": x["authority"], "label": authority.LABELS[x["authority"]],
                      "signature": {"signer": s.signer, "acting_for": s.acting_for, "decision": s.decision,
                                    "comment": s.comment, "signed_at": s.signed_at} if (s := signed.get(i)) else None,
                      "holders": authority.holders(db, x["authority"], a.amount) if db and i not in signed else []}
                     for i, x in enumerate(a.stages or [])]
    if signer is not None and a.status == "pending":
        can = signer.check(a)
        out |= {"can_sign": can.ok, "why_not": can.reason, "signing_for": can.acting_for}
    return out


def _run(r: WorkflowRun, detail: bool = False, signer: authority.Signer | None = None,
         db: Session | None = None) -> dict:
    out = {"id": r.id, "workflow": r.workflow, "workflow_title": engine.TITLES[r.workflow], "subject_id": r.subject_id,
           "title": r.title, "status": r.status, "risk_level": r.risk_level, "summary": r.summary,
           "provider": r.provider, "created_by": r.created_by, "created_at": r.created_at, "updated_at": r.updated_at,
           "outcome": (r.result or {}).get("outcome")}
    if detail:
        out["result"] = r.result
        out["steps"] = [{"ord": s.ord, "node": s.node, "label": s.label, "kind": s.kind, "status": s.status,
                         "detail": s.detail, "data": s.data, "duration_ms": s.duration_ms, "created_at": s.created_at}
                        for s in r.steps]
        out["approvals"] = [_approval(a, signer, db) for a in r.approvals]
    return out


@router.get("/workflows")
def list_runs(workflow: str | None = None, status: str | None = None, limit: int = Query(100, ge=1, le=500),
              db: Session = Depends(get_db), user: Principal = Depends(require("workflows:read"))):
    q = select(WorkflowRun).order_by(WorkflowRun.created_at.desc()).limit(limit)
    if workflow:
        q = q.where(WorkflowRun.workflow == workflow)
    if status:
        q = q.where(WorkflowRun.status == status)
    return [_run(r) for r in db.execute(q).scalars()]


@router.get("/workflows/subjects")
def startable(db: Session = Depends(get_db), user: Principal = Depends(require("workflows:read"))):
    """Cases that have not been processed yet, per workflow."""
    started = {(r.workflow, r.subject_id) for r in
               db.execute(select(WorkflowRun).where(WorkflowRun.case_key.is_not(None))).scalars()}
    loans = db.execute(select(LoanApplication).where(LoanApplication.status == "submitted")).scalars()
    invoices = db.execute(select(Invoice).where(Invoice.status == "received")).scalars()
    alerts = db.execute(select(FraudAlert).where(FraudAlert.status == "open")
                        .order_by(FraudAlert.score.desc()).limit(25)).scalars()
    return {
        "loan_review": [{"id": a.id, "label": f"{a.id} - {a.customer.name}, ${a.amount:,.0f} ({a.purpose})"}
                        for a in loans if ("loan_review", a.id) not in started],
        "vendor_payment": [{"id": i.id, "label": f"{i.id} - {i.vendor.name}, ${i.amount:,.2f}"}
                           for i in invoices if ("vendor_payment", i.id) not in started],
        "aml_triage": [{"id": a.id, "label": f"{a.id} - score {a.score:.2f}, {a.customer_id}"}
                       for a in alerts if ("aml_triage", a.id) not in started],
    }


@router.get("/workflows/{run_id}")
def get_run(run_id: str, db: Session = Depends(get_db), user: Principal = Depends(require("workflows:read"))):
    run = db.get(WorkflowRun, run_id)
    if run is None:
        raise HTTPException(404, "run not found")
    return _run(run, detail=True, signer=authority.Signer(db, user), db=db)


class StartIn(BaseModel):
    workflow: str = Field(pattern="^(loan_review|vendor_payment|aml_triage|network_case)$")
    subject_id: str = Field(min_length=3, max_length=40)


@router.post("/workflows", status_code=202)
def start_run(body: StartIn, background: BackgroundTasks, db: Session = Depends(get_db),
              user: Principal = Depends(require("workflows:start"))):
    try:
        title = _title(db, body.workflow, body.subject_id)
    except AttributeError as exc:
        raise HTTPException(404, "case not found") from exc
    try:
        run = engine.create_run(db, body.workflow, body.subject_id, user, title)
    except engine.CaseBusy as exc:
        raise HTTPException(409, "this case already has a workflow run") from exc
    background.add_task(engine.drive, run.id, run.lease_token)
    return _run(run)


class BulkIn(BaseModel):
    items: list[StartIn] = Field(min_length=1, max_length=25)


@router.post("/workflows/bulk", status_code=202)
def start_many(body: BulkIn, background: BackgroundTasks, db: Session = Depends(get_db),
               user: Principal = Depends(require("workflows:start"))):
    """Start several cases. One that is gone or already taken does not stop the others."""
    started, skipped = [], []
    for item in body.items:
        try:
            run = engine.create_run(db, item.workflow, item.subject_id, user, _title(db, item.workflow, item.subject_id))
        except (AttributeError, engine.CaseBusy):
            skipped.append(item.subject_id)
            continue
        started.append(run.id)
        background.add_task(engine.drive, run.id, run.lease_token)
    return {"started": started, "skipped": skipped}


@router.post("/workflows/{run_id}/retry", status_code=202)
def retry_run(run_id: str, background: BackgroundTasks, db: Session = Depends(get_db),
              user: Principal = Depends(require("workflows:start"))):
    """Continue a failed run from the step that failed."""
    if db.get(WorkflowRun, run_id) is None:
        raise HTTPException(404, "run not found")
    try:
        token = engine.retry(db, run_id, user)
    except engine.ApprovalError as exc:
        raise HTTPException(exc.status, str(exc)) from exc
    background.add_task(engine.drive, run_id, token)
    return _run(db.get(WorkflowRun, run_id, populate_existing=True))


@router.get("/approvals")
def list_approvals(status: str = "pending", db: Session = Depends(get_db),
                   user: Principal = Depends(require("workflows:read"))):
    q = select(Approval).order_by(Approval.requested_at.desc() if status != "pending" else Approval.requested_at)
    if status != "all":
        q = q.where(Approval.status == status)
    signer = authority.Signer(db, user)
    return [_approval(a, signer) for a in db.execute(q.limit(200)).scalars()]


class DecisionIn(BaseModel):
    decision: str = Field(pattern="^(approved|rejected)$")
    comment: str | None = Field(default=None, max_length=1000)
    draft_version: int | None = None  # the version of the narrative the signer read


@router.post("/approvals/{approval_id}/decision")
def decide(approval_id: str, body: DecisionIn, request: Request, db: Session = Depends(get_db),
           user: Principal = Depends(require("approvals:decide"))):
    try:
        approval = engine.decide(db, approval_id, user, body.decision, body.comment, client_ip(request),
                                 body.draft_version)
    except engine.ApprovalError as exc:
        raise HTTPException(exc.status, str(exc)) from exc
    return _approval(approval) | {"run": _run(approval.run)}


class CallbackIn(BaseModel):
    contact: str = Field(min_length=2, max_length=120)
    confirmed: bool


class FactorIn(BaseModel):
    factor: str = Field(max_length=40)


class ClaimIn(BaseModel):
    text: str = Field(max_length=2_000)
    evidence: list[str] = Field(default=[], max_length=60)


class DraftIn(BaseModel):
    version: int
    claims: list[ClaimIn] = Field(min_length=1, max_length=40)


def _changed(db: Session, user: Principal, change, *args) -> dict:
    try:
        approval = change(db, *args)
    except engine.ApprovalError as exc:
        raise HTTPException(exc.status, str(exc)) from exc
    return _approval(approval, authority.Signer(db, user), db)


@router.post("/approvals/{approval_id}/callback")
def callback(approval_id: str, body: CallbackIn, request: Request, db: Session = Depends(get_db),
             user: Principal = Depends(require("workflows:start"))):
    """Record the call to the vendor's number on file. Whoever records it cannot sign the payment."""
    return _changed(db, user, conditions.record_callback, approval_id, user, body.contact.strip(), body.confirmed,
                    client_ip(request))


@router.post("/approvals/{approval_id}/factor")
def factor(approval_id: str, body: FactorIn, request: Request, db: Session = Depends(get_db),
           user: Principal = Depends(require("workflows:start"))):
    return _changed(db, user, conditions.set_factor, approval_id, user, body.factor, client_ip(request))


@router.put("/approvals/{approval_id}/draft")
def edit_draft(approval_id: str, body: DraftIn, request: Request, db: Session = Depends(get_db),
               user: Principal = Depends(require("workflows:start"))):
    return _changed(db, user, conditions.edit_draft, approval_id, user, body.version,
                    [c.model_dump() for c in body.claims], client_ip(request))
