"""Dashboard metrics and model-quality reports."""

from __future__ import annotations

import json
import statistics
from collections import Counter, defaultdict
from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import Account, Approval, AnswerRecord, AuditEvent, FraudAlert, Transaction, WorkflowRun
from app.security.auth import Principal, require

router = APIRouter(prefix="/api/metrics", tags=["metrics"])
EVAL_RESULTS = Path(__file__).resolve().parents[2] / "eval" / "results.json"


_aware = clock.aware


def _fraud_pr_auc() -> float | None:
    from app.fraud.model import metrics as fraud_metrics

    try:
        return fraud_metrics()["model"]["pr_auc"]
    except Exception:
        return None


def cash_flow(db: Session, days: int = 60) -> list[dict]:
    """Per day, oldest first and today last: what customers received and spent, and what this desk paid out."""
    today = clock.now().date()
    flow = {(today - timedelta(days=i)).isoformat(): dict.fromkeys(("money_in", "money_out", "payments", "loans"), 0.0)
            for i in range(days, -1, -1)}
    for ts, amount, direction in db.execute(select(Transaction.ts, Transaction.amount, Transaction.direction)
                                            .where(Transaction.ts >= clock.now() - timedelta(days=days + 1))):
        if day := flow.get(_aware(ts).date().isoformat()):
            day["money_in" if direction == "credit" else "money_out"] += abs(amount)
    released = {("vendor_payment", "paid"): "payments", ("loan_review", "approved"): "loans"}
    for r in db.execute(select(WorkflowRun).where(WorkflowRun.status == "completed")).scalars():
        series, day = released.get((r.workflow, r.result.get("outcome"))), flow.get(_aware(r.updated_at).date().isoformat())
        if series and day:
            day[series] += r.result.get("amount") or 0
    return [{"date": d, **{k: round(v, 2) for k, v in values.items()}} for d, values in flow.items()]


def overview_numbers(db: Session) -> dict:
    since = clock.now() - timedelta(days=30)
    runs = [r for r in db.execute(select(WorkflowRun)).scalars() if _aware(r.created_at) >= since]
    done = [r for r in runs if r.status in ("completed", "rejected")]
    approvals = db.execute(select(Approval)).scalars().all()
    run_ids_with_approval = {a.run_id for a in approvals}
    straight = [r for r in done if r.id not in run_ids_with_approval]
    decided = [a for a in approvals if a.decided_at]
    minutes = [(_aware(a.decided_at) - _aware(a.requested_at)).total_seconds() / 60 for a in decided]
    open_alerts = db.execute(select(func.count()).select_from(FraudAlert).where(FraudAlert.status == "open")).scalar_one()
    pending = sum(1 for a in approvals if a.status == "pending")
    answers = db.execute(select(AnswerRecord)).scalars().all()

    by_day: dict[str, Counter] = defaultdict(Counter)
    for r in runs:
        by_day[_aware(r.created_at).date().isoformat()][r.workflow] += 1
    days = [(since + timedelta(days=i)).date().isoformat() for i in range(31)]
    outcome = Counter((r.workflow, (r.result or {}).get("outcome", r.status)) for r in runs)
    money_paid = sum((r.result or {}).get("amount", 0) for r in runs
                     if r.workflow == "vendor_payment" and (r.result or {}).get("outcome") == "paid")
    loans_booked = sum((r.result or {}).get("amount", 0) for r in runs
                       if r.workflow == "loan_review" and (r.result or {}).get("outcome") == "approved")
    alert_scores = [a.score for a in db.execute(select(FraudAlert)).scalars()]
    return {
        "kpis": {
            "runs_30d": len(runs),
            "automation_rate": round(len(straight) / max(1, len(done)), 3),
            "pending_approvals": pending,
            "open_alerts": open_alerts,
            "median_decision_minutes": int(statistics.median(minutes)) if minutes else 0,
            "payments_released": round(money_paid, 2),
            "loans_booked": round(loans_booked, 2),
            "questions_answered": len(answers),
            "grounded_rate": round(sum(a.grounded for a in answers) / max(1, len(answers)), 3),
            "audit_events": db.execute(select(func.count()).select_from(AuditEvent)).scalar_one(),
            "fraud_pr_auc": _fraud_pr_auc(),
        },
        "cash_flow": cash_flow(db),
        "accounts": [{"kind": kind, "count": n, "balance": round(total, 2)} for kind, n, total in db.execute(
            select(Account.kind, func.count(), func.sum(Account.balance)).group_by(Account.kind).order_by(Account.kind))],
        "runs_by_day": [{"date": d, **{w: by_day[d][w] for w in ("loan_review", "vendor_payment", "aml_triage")}}
                        for d in days],
        "outcomes": [{"workflow": w, "outcome": o, "count": c} for (w, o), c in sorted(outcome.items())],
        "risk_mix": dict(Counter(r.risk_level for r in runs)),
        "alert_score_histogram": [
            {"bucket": f"{b / 10:.1f}", "count": sum(1 for s in alert_scores if b / 10 <= s < (b + 1) / 10)}
            for b in range(2, 10)
        ],
    }


@router.get("/overview")
def overview(db: Session = Depends(get_db), user: Principal = Depends(require("metrics:read"))):
    return overview_numbers(db)


@router.get("/models")
def models(user: Principal = Depends(require("metrics:read"))):
    from app.fraud.model import metrics as fraud_metrics

    rag = json.loads(EVAL_RESULTS.read_text()) if EVAL_RESULTS.exists() else None
    if rag:
        rag.pop("rows", None)
    return {"rag": rag, "fraud": fraud_metrics()}
