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
- A run is owned by one worker at a time through a lease in the database. If the process dies,
  the lease lapses and the recovery loop continues from the last checkpoint. A step can
  therefore run twice, so every step with an outside effect is idempotent.
"""

from __future__ import annotations

import logging
import operator
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import contextmanager
from datetime import timedelta
from functools import lru_cache
from typing import Annotated, Any, TypedDict

from langgraph.types import Command, interrupt
from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import SessionLocal
from app.llm.client import LLMError, LLMGateway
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
        from langgraph.checkpoint.postgres import PostgresSaver
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        # A pool that checks connections before use: with one long-lived connection, a database
        # failover would leave every later approval failing until the process is restarted.
        pool = ConnectionPool(settings.sqlalchemy_url.replace("postgresql+psycopg://", "postgresql://"),
                              min_size=1, max_size=5, open=True, check=ConnectionPool.check_connection,
                              kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row})
        saver = PostgresSaver(pool)
    else:
        from langgraph.checkpoint.sqlite import SqliteSaver

        path = settings.sqlalchemy_url.removeprefix("sqlite:///").removesuffix(".db") + "-checkpoints.db"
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
                self.db.rollback()
                self.status, self.detail = "fail", public_error(exc)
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


def public_error(exc: BaseException) -> str:
    """What a user may read. Exception text can carry SQL, paths or customer data: that goes to
    the log, not to the case file."""
    if isinstance(exc, LLMError):
        return str(exc)
    if isinstance(exc, KeyError) and type(exc).__name__ == "NotFound":
        return str(exc)
    return f"Internal error ({type(exc).__name__})"


def step(state: State, node: str, label: str, kind: str) -> StepContext:
    return StepContext(state, node, label, kind)


def llm() -> LLMGateway:
    return LLMGateway()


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
                with audit.serialized(db):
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


class CaseBusy(Exception):
    """Another run already owns this case."""


def case_key(workflow: str, subject_id: str) -> str:
    return f"{workflow}:{subject_id}"


def create_run(db: Session, workflow: str, subject_id: str, user: Principal, title: str) -> WorkflowRun:
    if workflow not in TITLES:
        raise ValueError(f"unknown workflow {workflow}")
    run = WorkflowRun(workflow=workflow, subject_id=subject_id, title=title, status="running",
                      created_by=user.email, created_role=user.role, provider=LLMGateway().mode,
                      case_key=case_key(workflow, subject_id), attempts=0, lease_token=uuid.uuid4().hex,
                      lease_until=clock.wall() + timedelta(seconds=get_settings().lease_seconds))
    with audit.serialized(db):
        db.add(run)
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            raise CaseBusy(f"{subject_id} already has a run") from exc
        audit.record(db, actor=user.email, role=user.role, action="workflow.started", resource_type="workflow_run",
                     resource_id=run.id, details={"workflow": workflow, "subject_id": subject_id})
    return run


# ---------------------------------------------------------------- lease

def _claim(run_id: str, token: str | None = None) -> str | None:
    """Become the only worker on a run. `token` is the reservation handed out when the run was
    created or resumed; without it the previous lease has to have lapsed."""
    mine, now = uuid.uuid4().hex, clock.wall()
    free = or_(WorkflowRun.lease_until.is_(None), WorkflowRun.lease_until < now)
    if token:
        free = or_(free, WorkflowRun.lease_token == token)
    with SessionLocal() as db:
        claimed = db.execute(
            update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.status == "running", free)
            .values(lease_token=mine, lease_until=now + timedelta(seconds=get_settings().lease_seconds),
                    attempts=WorkflowRun.attempts + 1)
            .execution_options(synchronize_session=False)).rowcount
        db.commit()
    return mine if claimed else None


@contextmanager
def _heartbeat(run_id: str, token: str):
    """Renew the lease while the graph runs (a model call can outlast one lease)."""
    seconds, stop = get_settings().lease_seconds, threading.Event()

    def beat():
        while not stop.wait(seconds / 3):
            try:
                with SessionLocal() as db:
                    db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.lease_token == token)
                               .values(lease_until=clock.wall() + timedelta(seconds=seconds))
                               .execution_options(synchronize_session=False))
                    db.commit()
            except Exception:
                log.warning("could not renew the lease of run %s", run_id, exc_info=True)

    thread = threading.Thread(target=beat, name=f"lease-{run_id}", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=5)


def _release(run_id: str, token: str, **fields) -> None:
    with SessionLocal() as db:
        db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.lease_token == token)
                   .values(**{"lease_token": None, "lease_until": None, **fields})
                   .execution_options(synchronize_session=False))
        db.commit()


TRANSIENT = (LLMError, OperationalError, ConnectionError, TimeoutError)


def _next_input(run: WorkflowRun, approval: Approval | None, snapshot) -> tuple[bool, Any]:
    """Where to continue from: (has work, graph input)."""
    if not snapshot.next and not snapshot.values:
        return True, {"run_id": run.id, "subject_id": run.subject_id, "actor": run.created_by,
                      "actor_role": run.created_role or "analyst", "ctx": {}, "flags": [], "blockers": [],
                      "citations": []}
    if any(task.interrupts for task in snapshot.tasks):
        if approval is None or approval.status == "pending":
            return False, None
        return True, Command(resume={"decision": approval.status, "by": approval.decided_by,
                                     "role": approval.decided_role or "approver", "comment": approval.comment})
    return bool(snapshot.next), None


def drive(run_id: str, token: str | None = None) -> bool:
    """Advance a run until it finishes, waits for a person, or fails. Safe to call twice: only
    the caller that gets the lease does anything."""
    mine = _claim(run_id, token)
    if mine is None:
        return False
    with SessionLocal() as db:
        run = db.get(WorkflowRun, run_id)
        approval = db.execute(select(Approval).where(Approval.run_id == run_id)).scalar_one_or_none()
        attempts = run.attempts or 1
        workflow = run.workflow
    try:
        with _heartbeat(run_id, mine):
            g = graph(workflow)
            has_work, payload = _next_input(run, approval, g.get_state(_config(run_id)))
            if has_work:
                g.invoke(payload, _config(run_id))
            elif approval is not None and approval.status == "pending":
                _release(run_id, mine, status="awaiting_approval", attempts=0)
                return True
        _release(run_id, mine, attempts=0)
    except Exception as exc:  # keep the failure on the run instead of losing it
        log.exception("run %s failed on attempt %s", run_id, attempts)
        if isinstance(exc, TRANSIENT) and attempts < get_settings().max_run_attempts:
            _release(run_id, mine, lease_until=clock.wall() + timedelta(seconds=2 ** attempts))
        else:
            fail(run_id, mine, exc)
    return True


def fail(run_id: str, token: str, exc: BaseException) -> None:
    with SessionLocal() as db, audit.serialized(db):
        run = db.get(WorkflowRun, run_id)
        if run.lease_token != token:
            return
        run.status, run.summary = "failed", public_error(exc)
        run.lease_token = run.lease_until = None
        audit.record(db, actor="workflow-engine", role="system", action="workflow.failed",
                     resource_type="workflow_run", resource_id=run_id, outcome="error",
                     details={"error": type(exc).__name__, "attempts": run.attempts})


def retry(db: Session, run_id: str, user: Principal) -> str:
    """Continue a failed run from its last checkpoint. Returns the reservation for `drive`."""
    token = uuid.uuid4().hex
    with audit.serialized(db):
        changed = db.execute(
            update(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.status == "failed")
            .values(status="running", summary=None, attempts=0, lease_token=token,
                    lease_until=clock.wall() + timedelta(seconds=get_settings().lease_seconds))
            .execution_options(synchronize_session=False)).rowcount
        if not changed:
            db.rollback()
            raise ApprovalError(409, "only a failed run can be retried")
        audit.record(db, actor=user.email, role=user.role, action="workflow.retried", resource_type="workflow_run",
                     resource_id=run_id)
    return token


def recover() -> int:
    """Pick up runs whose worker died, and approved runs whose resume never happened."""
    with SessionLocal() as db:
        stale = db.execute(select(WorkflowRun.id).where(
            WorkflowRun.status == "running",
            or_(WorkflowRun.lease_until.is_(None), WorkflowRun.lease_until < clock.wall()))).scalars().all()
        exhausted = {r for r in db.execute(select(WorkflowRun.id).where(and_(
            WorkflowRun.id.in_(stale), WorkflowRun.attempts >= get_settings().max_run_attempts))).scalars()}
    done = 0
    for run_id in stale:
        if run_id in exhausted:  # it keeps taking the worker down with it
            token = _claim(run_id)
            if token:
                fail(run_id, token, RuntimeError("attempts exhausted"))
        else:
            done += drive(run_id)
    return done


class RecoveryLoop:
    def __init__(self) -> None:
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="run-recovery", daemon=True)

    def _run(self) -> None:
        while not self._stop.wait(get_settings().recovery_interval_seconds):
            try:
                recover()
            except Exception:
                log.exception("recovery pass failed")

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        """Let a pass in progress finish; anything it leaves behind is resumed after restart."""
        self._stop.set()
        self._thread.join(timeout=20)


# ---------------------------------------------------------------- decisions

class ApprovalError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _deny(db: Session, approval: Approval, user: Principal, ip: str | None, reason: str, message: str):
    audit.record(db, actor=user.email, role=user.role, action="approval.denied", resource_type="approval",
                 resource_id=approval.id, outcome="denied", ip=ip, details={"reason": reason})
    raise ApprovalError(403, message)


def decide(db: Session, approval_id: str, user: Principal, decision: str, comment: str | None,
           ip: str | None = None) -> Approval:
    approval = db.get(Approval, approval_id)
    if approval is None:
        raise ApprovalError(404, "approval not found")
    if decision not in ("approved", "rejected"):
        raise ApprovalError(422, "decision must be approved or rejected")
    allowed = {"approver": {"approver", "admin"}, "admin": {"admin"}}[approval.required_role]
    if user.role not in allowed:
        _deny(db, approval, user, ip, f"requires {approval.required_role}",
              f"this action requires the {approval.required_role} role")
    if user.email in (approval.requested_by, approval.run.created_by):
        _deny(db, approval, user, ip, "segregation of duties: cannot approve own request",
              "segregation of duties: you cannot approve a run you started")
    if decision == "rejected" and not (comment or "").strip():
        raise ApprovalError(422, "a comment is required when rejecting")

    run_id, token = approval.run_id, uuid.uuid4().hex
    with audit.serialized(db):
        # One statement decides who was first. Two approvers clicking at the same moment both
        # read "pending"; only one of these updates matches a row.
        won = db.execute(update(Approval).where(Approval.id == approval_id, Approval.status == "pending")
                         .values(status=decision, decided_by=user.email, decided_role=user.role,
                                 decided_at=utcnow(), comment=comment)
                         .execution_options(synchronize_session=False)).rowcount
        if not won:
            db.rollback()
            raise ApprovalError(409, f"approval already {db.get(Approval, approval_id, populate_existing=True).status}")
        db.execute(update(WorkflowRun).where(WorkflowRun.id == run_id)
                   .values(status="running", attempts=0, lease_token=token,
                           lease_until=clock.wall() + timedelta(seconds=get_settings().lease_seconds))
                   .execution_options(synchronize_session=False))
        audit.record(db, actor=user.email, role=user.role, action=f"approval.{decision}", resource_type="approval",
                     resource_id=approval_id, ip=ip,
                     details={"run_id": run_id, "action": approval.action, "comment": comment,
                              "amount": approval.amount})
    # The decision is durable from here on. If this process dies now, recovery resumes the run.
    drive(run_id, token)
    db.expire_all()
    return db.get(Approval, approval_id)


def finish(state: State, status: str, summary: str, result: dict, risk: str | None = None) -> None:
    with SessionLocal() as db, audit.serialized(db):
        run = db.get(WorkflowRun, state["run_id"])
        run.status, run.summary, run.result = status, summary, result
        run.updated_at = utcnow()
        if risk:
            run.risk_level = risk
        audit.record(db, actor="workflow-engine", role="system", action=f"workflow.{status}",
                     resource_type="workflow_run", resource_id=state["run_id"],
                     details={"summary": summary[:300], **{k: v for k, v in result.items() if k != "memo"}})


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
