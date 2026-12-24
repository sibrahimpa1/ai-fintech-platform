"""Transaction-monitoring alert triage (fraud / AML).

    load_alert -> customer_context -> activity_patterns -> cite_procedure -> draft_narrative
      -> route -> (request_approval: file SAR) -> close_out

Alerts come from the fraud model (real-time scoring) and from AML pattern rules. The agent
gathers the context an investigator would, explains the model score feature by feature,
checks for structuring, and drafts the SAR narrative. Filing a SAR is a regulatory act, so
it always needs a human approver (the BSA Officer's delegate); low-risk alerts are closed
with the reasoning recorded.
"""

from __future__ import annotations

import json

from langgraph.graph import END, START, StateGraph

from app.bank import service
from app.config import get_settings
from app.fraud.features import FEATURE_LABELS
from app.fraud.model import describe
from app.models import FraudAlert, Transaction
from app.workflows.engine import State, approval_node, finish, llm, policy_citations, register, step

NARRATIVE_SCHEMA = {
    "type": "object",
    "properties": {
        "narrative": {"type": "string"},
        "suspicious_activity_types": {"type": "array", "items": {"type": "string"}},
        "recommendation": {"type": "string", "enum": ["file_sar", "close"]},
    },
    "required": ["narrative", "suspicious_activity_types", "recommendation"],
    "additionalProperties": False,
}


def load_alert(state: State) -> dict:
    with step(state, "load_alert", "Load alert and model explanation", "tool") as s:
        alert = s.db.get(FraudAlert, state["subject_id"])
        if alert is None:
            raise service.NotFound(f"alert {state['subject_id']} not found")
        txn = s.db.get(Transaction, alert.transaction_id)
        reasons = [describe(c) for c in alert.contributions if c["feature"] in FEATURE_LABELS]
        data = {"alert": {"id": alert.id, "score": alert.score, "contributions": alert.contributions,
                          "reasons": reasons or [c["label"] for c in alert.contributions]},
                "transaction": {"id": txn.id, "ts": txn.ts.isoformat(), "amount": abs(txn.amount),
                                "merchant": txn.merchant, "category": txn.category, "channel": txn.channel,
                                "country": txn.country, "direction": txn.direction},
                "customer_id": alert.customer_id}
        alert.status = "in_review"
        alert.workflow_run_id = state["run_id"]
        s.db.commit()
        s.data = data
        s.detail = f"Score {alert.score:.2f} on ${abs(txn.amount):,.2f} at {txn.merchant} ({txn.country})"
    return {"ctx": data}


def customer_context(state: State) -> dict:
    with step(state, "customer_context", "Customer profile and KYC risk rating (core banking API)", "tool") as s:
        profile = service.customer_profile(s.db, state["ctx"]["customer_id"])
        info = {k: profile[k] for k in ("id", "name", "risk_rating", "pep", "customer_since", "state")}
        s.data = info
        s.detail = f"{profile['name']}, risk rating {profile['risk_rating']}, customer since {profile['customer_since']}"
    return {"ctx": {"customer": info}}


def activity_patterns(state: State) -> dict:
    cid = state["ctx"]["customer_id"]
    with step(state, "activity_patterns", "30-day activity and structuring analysis", "tool") as s:
        patterns = service.aml_patterns(s.db, cid)
        recent = [{"ts": t.ts.isoformat(), "amount": abs(t.amount), "merchant": t.merchant, "country": t.country,
                   "score": t.fraud_score}
                  for t in service.transactions(s.db, cid, days=30) if (t.fraud_score or 0) >= 0.3][:10]
        s.data = {"patterns": patterns, "other_high_score_transactions": recent}
        s.status = "warn" if patterns["structuring_suspected"] else "ok"
        s.detail = (f"{patterns['cash_deposits_8k_to_10k']} cash deposits between $8,000 and $10,000 (structuring "
                    "suspected)" if patterns["structuring_suspected"]
                    else f"{len(recent)} other elevated-score transactions in 30 days")
    flags = []
    if patterns["structuring_suspected"]:
        flags.append("Multiple cash deposits just under $10,000 (structuring red flag)")
    if state["ctx"]["alert"]["score"] >= get_settings().fraud_block_score:
        flags.append(f"Fraud model score {state['ctx']['alert']['score']:.2f} is high priority")
    if len(recent) >= 3:
        flags.append(f"{len(recent)} elevated-score transactions in 30 days")
    return {"ctx": {"patterns": patterns, "recent": recent}, "flags": flags}


def cite_procedure(state: State) -> dict:
    with step(state, "policy_citations", "Retrieve AML procedure sections (RAG)", "rag") as s:
        cites = policy_citations(state, [
            ("SAR deadline", "SAR filed within 30 calendar days of initial detection"),
            ("Structuring", "structuring red flags multiple cash deposits just under $10,000"),
            ("Alert SLA", "alert triage SLA business days"),
            ("Tipping off", "tipping-off prohibition do not tell the customer"),
        ], "aml-kyc-procedures")
        s.data = {"citations": cites}
        s.detail = f"{len(cites)} passages from the BSA/AML and KYC Procedures"
    return {"citations": cites}


def draft_narrative(state: State) -> dict:
    ctx, flags = state["ctx"], state.get("flags", [])
    rec = "file_sar" if flags else "close"

    def mock():
        t = ctx["transaction"]
        p = ctx["patterns"]
        lines = [f"Transaction-monitoring alert {ctx['alert']['id']} was generated on {t['ts'][:10]} for customer "
                 f"{ctx['customer']['id']} (risk rating {ctx['customer']['risk_rating']})."]
        if p["structuring_suspected"]:
            lines.append(f"In the last 30 days the customer made {p['cash_deposits_8k_to_10k']} cash deposits "
                         f"between $8,000 and $10,000 totalling ${p['cash_deposit_total']:,.2f}, a pattern consistent "
                         "with structuring to avoid Currency Transaction Report filing.")
        else:
            lines.append(f"The flagged {t['channel'].replace('_', ' ')} transaction of ${t['amount']:,.2f} at "
                         f"{t['merchant']} ({t['country']}) scored {ctx['alert']['score']:.2f}. Main drivers: "
                         + "; ".join(ctx["alert"]["reasons"][:3]) + ".")
        lines.append("Recommendation: " + ("file a SAR within 30 calendar days of initial detection." if rec == "file_sar"
                                           else "close as not suspicious; no further action."))
        return {"narrative": " ".join(lines),
                "suspicious_activity_types": (["structuring"] if p["structuring_suspected"] else
                                              (["card fraud / account takeover"] if flags else [])),
                "recommendation": rec}

    facts = {k: ctx[k] for k in ("alert", "transaction", "customer", "patterns", "recent")}
    with step(state, "draft_narrative", "Draft investigation narrative (LLM)", "llm") as s:
        out = llm().run(
            task="aml_triage.narrative",
            system=("You are an AML investigator. Draft a factual, neutral SAR-style narrative (who, what, when, "
                    "where, why suspicious) from the facts only. Do not speculate beyond them and do not include "
                    "account numbers. Recommend file_sar if the review flags indicate suspicious activity, "
                    "otherwise close. A human approves any filing."),
            prompt=f"<facts>{json.dumps(facts, default=str)}</facts>\n<review_flags>{json.dumps(flags)}</review_flags>",
            schema=NARRATIVE_SCHEMA, mock=mock, db=s.db, actor=state["actor"], role=state["actor_role"],
            resource_id=state["run_id"],
        )
        if flags and out["recommendation"] != "file_sar":
            out["recommendation"] = "file_sar"  # code-owned control: flagged alerts always go to a human
        s.data = out
        s.detail = out["narrative"][:240]
    return {"ctx": {"narrative": out}, "recommendation": out["recommendation"]}


def route(state: State) -> str:
    return "request_approval" if state["recommendation"] == "file_sar" else "close_out"


def _approval_action(state: State):
    return (f"File SAR for customer {state['ctx']['customer']['id']} (alert {state['ctx']['alert']['id']})",
            "approver", None)


def close_out(state: State) -> dict:
    ctx, decision = state["ctx"], state.get("approval")
    with step(state, "close_out", "File SAR / close alert (regulatory filing API)", "action") as s:
        alert = s.db.get(FraudAlert, ctx["alert"]["id"])
        filing = None
        if decision is None:
            alert.status = "closed"
            outcome, status, summary = "closed", "completed", "Closed as not suspicious after automated review"
        elif decision["decision"] == "approved":
            filing = service.file_sar(s.db, state["run_id"], [ctx["customer"]["id"]], ctx["narrative"]["narrative"])
            alert.status = "sar_filed"
            outcome, status = "sar_filed", "completed"
            summary = f"SAR {filing['filing_id']} filed, approved by {decision['by']}"
        else:
            alert.status = "closed"
            outcome, status = "closed", "rejected"
            summary = f"SAR not filed; closed by {decision['by']}: {decision.get('comment') or ''}".strip()
        s.db.commit()
        s.data = {"outcome": outcome, "filing": filing}
        s.detail = summary
    risk = "high" if state.get("flags") else "low"
    finish(state, status, summary, {"outcome": outcome, "filing": filing, "score": ctx["alert"]["score"],
                                    "narrative": ctx["narrative"]["narrative"]}, risk)
    return {}


@register("aml_triage")
def build() -> StateGraph:
    g = StateGraph(State)
    chain = [("load_alert", load_alert), ("customer_context", customer_context),
             ("activity_patterns", activity_patterns), ("cite_procedure", cite_procedure),
             ("draft_narrative", draft_narrative)]
    for name, fn in chain:
        g.add_node(name, fn)
    g.add_node("request_approval", approval_node(_approval_action))
    g.add_node("close_out", close_out)
    g.add_edge(START, "load_alert")
    for (a, _), (b, _) in zip(chain, chain[1:]):
        g.add_edge(a, b)
    g.add_conditional_edges("draft_narrative", route, ["request_approval", "close_out"])
    g.add_edge("request_approval", "close_out")
    g.add_edge("close_out", END)
    return g
