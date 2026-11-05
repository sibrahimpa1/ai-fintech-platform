"""Workflow engine: LangGraph state machines with durable human-in-the-loop approvals.

Design rules for financial workflows:
- The graph is explicit. Every tool call, policy check and model call is a node that
  writes a step record (inputs, outputs, timing), so a reviewer sees exactly what happened.
- Code decides when a human must approve, from the written policy thresholds. The LLM
  drafts memos and narratives and extracts fields; it never decides whether a control
  applies.
- Approval pauses the graph with `interrupt()`. State is checkpointed (Postgres in
  production, SQLite locally), so a run waiting for approval survives restarts and
  deploys, and resumes exactly where it stopped when an approver decides.
- Segregation of duties: the person who started a run cannot approve it.
"""

from __future__ import annotations

import logging
import operator
import sqlite3
import threading
import time
from collections.abc import Callable
from functools import lru_cache
from typing import Annotated, Any, TypedDict

from langgraph.types import Command, interrupt
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal
from app.llm.client import LLMGateway
from app.models import Approval, WorkflowRun, WorkflowStep, utcnow
from app.security import audit
from app.security.auth import Principal

log = logging.getLogger(__name__)


def merge(a: dict, b: dict) -> dict:
    return {**(a or {}), **(b or {})}


class State(TypedDict, total=False):
    run_id: str
    subject_id: str
    actor: str
    actor_role: str
    ctx: Annotated[dict, merge]  # facts gathered by the steps
    flags: Annotated[list, operator.add]  # reasons a human must review
    blockers: Annotated[list, operator.add]  # hard policy failures
    citations: Annotated[list, operator.add]  # policy passages the decision relies on
    recommendation: str
    approval: dict  # the approver's decision, set on resume


# ---------------------------------------------------------------- checkpointer

@lru_cache
def checkpointer():
    settings = get_settings()
    if settings.is_postgres:
        import psycopg
        from langgraph.checkpoint.postgres import PostgresSaver
        from psycopg.rows import dict_row

        conn_str = settings.sqlalchemy_url.replace("postgresql+psycopg://", "postgresql://")
        conn = psycopg.connect(conn_str, autocommit=True, prepare_threshold=0, row_factory=dict_row)
        saver = PostgresSaver(conn)
    else:
        from langgraph.checkpoint.sqlite import SqliteSaver

        path = settings.sqlalchemy_url.removeprefix("sqlite:///").replace(".db", "-checkpoints.db")
        saver = SqliteSaver(sqlite3.connect(path, check_same_thread=False))
    saver.setup()
    return saver


# ---------------------------------------------------------------- step recording

class StepContext:
    """Used inside a node: `with step(state, "node", "Label", "tool") as s: ...`."""

    def __init__(self, state: State, node: str, label: str, kind: str):
        self.state, self.node, self.label, self.kind = state, node, label, kind
        self.status, self.detail, self.data = "ok", None, {}
        self.db: Session = SessionLocal()

    def __enter__(self):
        self.started = time.time()
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            if exc is not None:
                self.status, self.detail = "fail", f"{type(exc).__name__}: {exc}"
            run_id = self.state["run_id"]
            exists = self.db.execute(
                select(WorkflowStep).where(WorkflowStep.run_id == run_id, WorkflowStep.node == self.node)
            ).scalar_one_or_none()
            if exists is None:  # nodes may re-run on resume; record each step once
                ord_ = len(self.db.execute(select(WorkflowStep.id).where(WorkflowStep.run_id == run_id)).all())
                self.db.add(WorkflowStep(run_id=run_id, ord=ord_, node=self.node, label=self.label, kind=self.kind,
                                         status=self.status, detail=self.detail, data=self.data,
                                         duration_ms=int((time.time() - self.started) * 1000)))
            else:
                exists.status, exists.detail, exists.data = self.status, self.detail, self.data
            self.db.commit()
        finally:
            self.db.close()
        return False


def step(state: State, node: str, label: str, kind: str) -> StepContext:
    return StepContext(state, node, label, kind)


def llm() -> LLMGateway:
    return LLMGateway()


def set_run(db: Session, run_id: str, **fields) -> WorkflowRun:
    run = db.get(WorkflowRun, run_id)
    for k, v in fields.items():
        setattr(run, k, v)
    run.updated_at = utcnow()
    db.commit()
    return run


# ---------------------------------------------------------------- approval node

def approval_node(action_for: Callable[[State], tuple[str, str, float | None]]):
    """Build the human-approval node. `action_for(state)` -> (action, required_role, amount)."""

    def request_approval(state: State) -> dict:
        db = SessionLocal()
        try:
            run_id = state["run_id"]
            approval = db.execute(select(Approval).where(Approval.run_id == run_id)).scalar_one_or_none()
            if approval is None:
                action, role, amount = action_for(state)
                approval = Approval(run_id=run_id, action=action, reasons=state.get("flags", []) +
                                    state.get("blockers", []), required_role=role, amount=amount,
                                    requested_by=state["actor"])
                db.add(approval)
                run = db.get(WorkflowRun, run_id)
                run.status = "awaiting_approval"
                run.risk_level = "high" if (state.get("blockers") or role == "admin") else "medium"
                db.flush()
                audit.record(db, actor="workflow-engine", role="system", action="approval.requested",
                             resource_type="workflow_run", resource_id=run_id,
                             details={"approval_id": approval.id, "action": action, "required_role": role,
                                      "reasons": approval.reasons})
                with step(state, "request_approval", "Human approval required", "approval") as s:
                    s.status = "waiting"
                    s.detail = f"{action} (requires {role})"
                    s.data = {"approval_id": approval.id, "reasons": approval.reasons, "required_role": role}
            approval_id = approval.id
        finally:
            db.close()

        decision = interrupt({"approval_id": approval_id})  # graph pauses here until resumed

        db = SessionLocal()
        try:
            s = db.execute(select(WorkflowStep).where(WorkflowStep.run_id == state["run_id"],
                                                      WorkflowStep.node == "request_approval")).scalar_one()
            s.status = "ok" if decision["decision"] == "approved" else "warn"
            s.detail = f"{decision['decision'].title()} by {decision['by']}" + (
                f": {decision['comment']}" if decision.get("comment") else "")
            s.data = s.data | {"decision": decision}
            db.commit()
        finally:
            db.close()
        return {"approval": decision}

    return request_approval


# ---------------------------------------------------------------- registry & runner

_GRAPHS: dict[str, Any] = {}
_builders: dict[str, Callable] = {}
_lock = threading.Lock()

TITLES = {
    "loan_review": "Personal loan review",
    "vendor_payment": "Vendor invoice payment",
    "aml_triage": "Transaction-monitoring alert triage",
}


def register(name: str):
    def deco(builder):
        _builders[name] = builder
        return builder

    return deco


def graph(name: str):
    with _lock:
        if name not in _GRAPHS:
            from app.workflows import aml_triage, loan_review, vendor_payment  # noqa: F401  (register)

            _GRAPHS[name] = _builders[name]().compile(checkpointer=checkpointer())
        return _GRAPHS[name]


def _config(run_id: str) -> dict:
    return {"configurable": {"thread_id": run_id}}


def create_run(db: Session, workflow: str, subject_id: str, user: Principal, title: str) -> WorkflowRun:
    if workflow not in TITLES:
        raise ValueError(f"unknown workflow {workflow}")
    run = WorkflowRun(workflow=workflow, subject_id=subject_id, title=title, status="running",
                      created_by=user.email, provider=LLMGateway().mode)
    db.add(run)
    db.flush()
    audit.record(db, actor=user.email, role=user.role, action="workflow.started", resource_type="workflow_run",
                 resource_id=run.id, details={"workflow": workflow, "subject_id": subject_id})
    return run


def execute(run_id: str, workflow: str, subject_id: str, user: Principal) -> None:
    """Run a workflow until it completes or pauses for approval."""
    try:
        graph(workflow).invoke(
            {"run_id": run_id, "subject_id": subject_id, "actor": user.email, "actor_role": user.role, "ctx": {},
             "flags": [], "blockers": [], "citations": []},
            _config(run_id),
        )
    except Exception as exc:  # record the failure on the run instead of losing it
        log.exception("workflow %s failed", run_id)
        db = SessionLocal()
        try:
            set_run(db, run_id, status="failed", summary=f"Failed: {type(exc).__name__}: {exc}")
            audit.record(db, actor="workflow-engine", role="system", action="workflow.failed",
                         resource_type="workflow_run", resource_id=run_id, outcome="error",
                         details={"error": str(exc)[:500]})
        finally:
            db.close()


class ApprovalError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def decide(db: Session, approval_id: str, user: Principal, decision: str, comment: str | None,
           ip: str | None = None) -> Approval:
    approval = db.get(Approval, approval_id)
    if approval is None:
        raise ApprovalError(404, "approval not found")
    if approval.status != "pending":
        raise ApprovalError(409, f"approval already {approval.status}")
    if decision not in ("approved", "rejected"):
        raise ApprovalError(422, "decision must be approved or rejected")
    allowed = {"approver": {"approver", "admin"}, "admin": {"admin"}}[approval.required_role]
    if user.role not in allowed:
        audit.record(db, actor=user.email, role=user.role, action="approval.denied", resource_type="approval",
                     resource_id=approval.id, outcome="denied", ip=ip,
                     details={"reason": f"requires {approval.required_role}"})
        raise ApprovalError(403, f"this action requires the {approval.required_role} role")
    if approval.requested_by == user.email or approval.run.created_by == user.email:
        audit.record(db, actor=user.email, role=user.role, action="approval.denied", resource_type="approval",
                     resource_id=approval.id, outcome="denied", ip=ip,
                     details={"reason": "segregation of duties: cannot approve own request"})
        raise ApprovalError(403, "segregation of duties: you cannot approve a run you started")
    if decision == "rejected" and not (comment or "").strip():
        raise ApprovalError(422, "a comment is required when rejecting")

    approval.status = decision
    approval.decided_by = user.email
    approval.decided_at = utcnow()
    approval.comment = comment
    approval.run.status = "running"
    db.commit()
    audit.record(db, actor=user.email, role=user.role, action=f"approval.{decision}", resource_type="approval",
                 resource_id=approval.id, ip=ip,
                 details={"run_id": approval.run_id, "action": approval.action, "comment": comment,
                          "amount": approval.amount})
    run_id, workflow = approval.run_id, approval.run.workflow
    graph(workflow).invoke(
        Command(resume={"decision": decision, "by": user.email, "role": user.role, "comment": comment}),
        _config(run_id),
    )
    db.expire_all()
    return db.get(Approval, approval_id)


def finish(state: State, status: str, summary: str, result: dict, risk: str | None = None) -> None:
    db = SessionLocal()
    try:
        fields: dict[str, Any] = {"status": status, "summary": summary, "result": result}
        if risk:
            fields["risk_level"] = risk
        set_run(db, state["run_id"], **fields)
        audit.record(db, actor="workflow-engine", role="system", action=f"workflow.{status}",
                     resource_type="workflow_run", resource_id=state["run_id"],
                     details={"summary": summary[:300], **{k: v for k, v in result.items() if k != "memo"}})
    finally:
        db.close()


_citation_cache: dict[tuple, Any] = {}


def policy_citations(state: State, queries: list[tuple[str, str]], doc_id: str) -> list[dict]:
    """Retrieve the policy passages that justify each check (shown next to the decision)."""
    from app.rag import retriever

    db = SessionLocal()
    try:
        out = []
        for check, query in queries:
            key = (retriever.version, doc_id, query)
            if key not in _citation_cache:
                _citation_cache[key] = retriever.search(db, query, k=1, doc_filter=[doc_id])
            hits = _citation_cache[key]
            if hits:
                h = hits[0]
                out.append({"check": check, "document_id": h.document_id, "document_title": h.document_title,
                            "section": h.section, "page": h.page, "text": h.text, "chunk_id": h.chunk_id})
        return out
    finally:
        db.close()
