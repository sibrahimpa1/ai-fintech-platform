"""Transaction-monitoring alert triage (fraud / AML).

    load_alert -> customer_context -> activity_patterns -> cite_procedure -> draft_narrative
      -> route -> (request_approval: file SAR) -> close_out

Alerts come from the fraud model (real-time scoring) and from AML pattern rules. The agent
gathers the context an investigator would, explains the model score feature by feature,
checks for structuring, and drafts the SAR narrative as claims tied to evidence. Filing a SAR is a regulatory act, so
it always needs a human approver (the BSA Officer's delegate); low-risk alerts are closed
with the reasoning recorded.
"""

from __future__ import annotations

from langgraph.graph import END, START, StateGraph

from app.bank import service
from app.config import get_settings
from app.evidence import Evidence, narrative
from app.fraud.features import FEATURE_LABELS
from app.fraud.model import describe
from app.models import FraudAlert, Transaction
from app.workflows.engine import State, approval_node, finish, policy_citations, register, step
from app.workflows.narratives import signed_narrative, write_claims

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


def gather_evidence(db, ctx: dict) -> Evidence:
    ev, alert, t, c, p = Evidence(), ctx["alert"], ctx["transaction"], ctx["customer"], ctx["patterns"]
    ev.add("Alert", f"{alert['id']}, score {alert['score']:.2f}", "Transaction monitoring", alert["id"])
    ev.add("Customer", f"{c['id']}, risk rating {c['risk_rating']}, customer since {c['customer_since']}",
           "Core banking", c["id"])
    ev.add("Transaction", f"{t['id']}: ${t['amount']:,.2f} at {t['merchant']} ({t['country']}, "
                          f"{t['channel'].replace('_', ' ')}) on {t['ts'][:10]}", "Core banking", t["id"])
    deposits = [d for d in service.transactions(db, c["id"], days=30)
                if d.category == "cash_deposit" and 8_000 <= -d.amount < 10_000]
    for d in sorted(deposits, key=lambda d: d.ts):
        ev.add("Cash deposit", f"{d.id}: ${-d.amount:,.2f} on {d.ts.date().isoformat()}", "Core banking", d.id)
    if deposits:
        ev.add("Deposits of $8,000 to $10,000", f"{len(deposits)} in {p['window_days']} days, "
               f"${sum(-d.amount for d in deposits):,.2f} in total", "Structuring rule", "aml-kyc-procedures")
    for reason in alert["reasons"][:3]:
        ev.add("Score driver", reason, "Fraud model", alert["id"])
    if ctx["recent"]:
        ev.add("Other elevated scores", f"{len(ctx['recent'])} transactions in 30 days", "Fraud model", c["id"])
    return ev


def draft_narrative(state: State) -> dict:
    ctx, flags = state["ctx"], state.get("flags", [])
    rec = "file_sar" if flags else "close"
    with step(state, "draft_narrative", "Draft investigation narrative (LLM)", "llm") as s:
        ev = gather_evidence(s.db, ctx)
        ids = {}
        for e in ev.items:
            ids.setdefault(e["label"], []).append(e["id"])

        def mock():
            t, p, c = ctx["transaction"], ctx["patterns"], ctx["customer"]
            claims = [(f"Alert {ctx['alert']['id']} was raised on {t['ts'][:10]} for customer {c['id']}, who has a "
                       f"{c['risk_rating']} risk rating.", ids["Alert"] + ids["Customer"] + ids["Transaction"])]
            if p["structuring_suspected"]:
                deposits = [e for e in ev.items if e["label"] == "Cash deposit"]
                total = next(e for e in ev.items if e["label"].startswith("Deposits of"))
                amount = total["value"].split("days, ")[1].split(" in total")[0]
                claims += [
                    (f"The customer made {len(deposits)} cash deposits of $8,000 to $10,000 totalling {amount}.",
                     [total["id"]] + [e["id"] for e in deposits]),
                    ("Each deposit was below the $10,000 reporting threshold, a pattern consistent with structuring.",
                     [total["id"]]),
                ]
            else:
                claims += [(f"The payment of ${t['amount']:,.2f} at {t['merchant']} ({t['country']}) scored "
                            f"{ctx['alert']['score']:.2f}.", ids["Alert"] + ids["Transaction"])]
                claims += [(f"Score driver: {e['value']}.", [e["id"]]) for e in ev.items if e["label"] == "Score driver"]
                if ctx["recent"]:
                    claims += [(f"There were {len(ctx['recent'])} elevated scores in 30 days.",
                                ids["Other elevated scores"])]
            return {"claims": [{"text": text, "evidence": e} for text, e in claims], "recommendation": rec}

        out = write_claims(state, s, "aml_triage.narrative", ev, flags, mock)
        if flags and out["recommendation"] != "file_sar":
            out["recommendation"] = "file_sar"  # code-owned control: flagged alerts always go to a human
        s.data = out | {"narrative": narrative(out)}
        s.detail = s.data["narrative"][:240]
    return {"ctx": {"narrative": s.data}, "recommendation": out["recommendation"]}


def route(state: State) -> str:
    return "request_approval" if state["recommendation"] == "file_sar" else "close_out"


def _approval_request(state: State, db) -> dict:
    return {"action": f"File SAR for customer {state['ctx']['customer']['id']} (alert {state['ctx']['alert']['id']})",
            "amount": None, "stages": [{"authority": "bsa_officer"}],
            "draft": {k: state["ctx"]["narrative"][k] for k in ("version", "claims", "evidence", "edited_by", "unsupported")}
            | {"kind": "sar", "editable": True}}


def close_out(state: State) -> dict:
    ctx, decision = state["ctx"], state.get("approval")
    with step(state, "close_out", "File SAR / close alert (regulatory filing API)", "action") as s:
        alert = s.db.get(FraudAlert, ctx["alert"]["id"])
        filing, text = None, signed_narrative(s.db, state["run_id"]) or ctx["narrative"]["narrative"]
        if decision is None:
            alert.status = "closed"
            outcome, status, summary = "closed", "completed", "Closed as not suspicious after automated review"
        elif decision["decision"] == "approved":
            filing = service.file_sar(s.db, state["run_id"], [ctx["customer"]["id"]], text)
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
                                    "narrative": text}, risk)
    return {}


@register("aml_triage")
def build() -> StateGraph:
    g = StateGraph(State)
    chain = [("load_alert", load_alert), ("customer_context", customer_context),
             ("activity_patterns", activity_patterns), ("cite_procedure", cite_procedure),
             ("draft_narrative", draft_narrative)]
    for name, fn in chain:
        g.add_node(name, fn)
    g.add_node("request_approval", approval_node(_approval_request))
    g.add_node("close_out", close_out)
    g.add_edge(START, "load_alert")
    for (a, _), (b, _) in zip(chain, chain[1:]):
        g.add_edge(a, b)
    g.add_conditional_edges("draft_narrative", route, ["request_approval", "close_out"])
    g.add_edge("request_approval", "close_out")
    g.add_edge("close_out", END)
    return g
