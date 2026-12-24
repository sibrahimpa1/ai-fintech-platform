"""Drafting with the model, checking with code. See app/evidence.py for what is checked."""

from __future__ import annotations

import json

from sqlalchemy import select

from app import evidence
from app.evidence import CLAIMS_SCHEMA, Evidence
from app.models import Approval
from app.workflows.engine import llm

SYSTEM = (
    "You are a financial crime investigator. Draft a factual, neutral SAR narrative (who, what, when, where, why "
    "suspicious) as a list of short claims. Every claim cites the ids of the evidence items it rests on. Use only "
    "amounts, dates, counts and record ids that appear in the evidence you cite. Do not speculate, and do not include "
    "account numbers. Recommend file_sar if the review flags indicate suspicious activity, otherwise close. A person "
    "decides on any filing."
)


def write_claims(state: dict, step, task: str, ev: Evidence, flags: list[str], mock) -> dict:
    """Draft claims and check them. A live model gets one chance to correct what failed; what is
    still unsupported stays visible and blocks the filing."""
    prompt = (f"<evidence>{json.dumps(ev.items)}</evidence>\n<review_flags>{json.dumps(flags)}</review_flags>")

    def ask(extra: str = "") -> dict:
        return llm().run(task=task, system=SYSTEM, prompt=prompt + extra, schema=CLAIMS_SCHEMA, mock=mock, db=step.db,
                         actor=state["actor"], role=state["actor_role"], resource_id=state["run_id"])

    out = ask()
    result = evidence.draft(out["claims"], ev.items)
    if result["unsupported"] and llm().mode == "anthropic":
        failed = [{"text": c["text"], "problems": c["issues"]} for c in result["claims"] if c["issues"]]
        out = ask(f"\n<rejected_claims>{json.dumps(failed)}</rejected_claims>")
        result = evidence.draft(out["claims"], ev.items)
    return result | {"recommendation": out["recommendation"]}


def signed_narrative(db, run_id: str) -> str | None:
    """The text the approver signed, which may differ from the model's draft."""
    approval = db.execute(select(Approval).where(Approval.run_id == run_id)).scalar_one_or_none()
    return evidence.narrative(approval.draft) if approval is not None and approval.draft else None
