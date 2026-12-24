"""Personal loan review workflow.

    fetch_application -> bureau_and_cashflow -> credit_checks -> fraud_screen
      -> policy_citations -> credit_memo -> route -> (request_approval) -> finalize

Auto-approval is allowed only when every Consumer Credit Policy check passes and the amount
is within the automated limit. Everything else (exceptions, declines, large loans, fraud
signals) goes to a human with the reasons and the policy text attached.
"""

from __future__ import annotations

import json
from datetime import timedelta

from langgraph.graph import END, START, StateGraph

from app import authority, clock, lending
from app.bank import service
from app.evidence import Evidence, draft
from app.config import get_settings
from app.models import LoanApplication
from app.workflows.engine import State, approval_node, finish, llm, policy_citations, register, step

MEMO_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "strengths": {"type": "array", "items": {"type": "string"}},
        "concerns": {"type": "array", "items": {"type": "string"}},
        "recommendation": {"type": "string", "enum": ["approve", "approve_with_review", "decline"]},
    },
    "required": ["summary", "strengths", "concerns", "recommendation"],
    "additionalProperties": False,
}


def fetch_application(state: State) -> dict:
    with step(state, "fetch_application", "Load application and customer (core banking API)", "tool") as s:
        app = s.db.get(LoanApplication, state["subject_id"])
        if app is None:
            raise service.NotFound(f"application {state['subject_id']} not found")
        profile = service.customer_profile(s.db, app.customer_id)
        data = {"application": {"id": app.id, "amount": app.amount, "term_months": app.term_months,
                                "purpose": app.purpose, "submitted_at": app.submitted_at},
                "customer": {k: profile[k] for k in ("id", "name", "ssn_last4", "state", "customer_since",
                                                      "employer", "employment_months", "annual_income")}}
        s.data = data
        s.detail = f"{profile['name']} ({profile['id']}) requests ${app.amount:,.0f} over {app.term_months} months"
    return {"ctx": data}


def bureau_and_cashflow(state: State) -> dict:
    cid = state["ctx"]["customer"]["id"]
    with step(state, "bureau_and_cashflow", "Credit bureau pull + 90-day cash-flow analysis", "tool") as s:
        bureau = service.credit_bureau_pull(s.db, cid)
        cash = service.cashflow_summary(s.db, cid, days=90)
        here = service.booked_here(s.db, s.db.get(LoanApplication, state["subject_id"]))
        s.data = {"bureau": bureau, "cashflow": cash, "booked_here": here}
        s.detail = (f"Score {bureau['score']}; verified income ${cash['verified_monthly_income']:,.0f}/mo; "
                    f"{cash['nsf_events']} NSF events in 90 days"
                    + (f"; ${here['monthly_payment']:,.2f}/mo on loans booked here" if here["loans"] else ""))
    return {"ctx": {"bureau": bureau, "cashflow": cash, "booked_here": here}}


def credit_checks(state: State) -> dict:
    ctx = state["ctx"]
    app, cust, bureau, cash, here = (ctx[k] for k in ("application", "customer", "bureau", "cashflow", "booked_here"))
    with step(state, "credit_checks", "Consumer Credit Policy checks", "policy") as s:
        # Income verified from payroll deposits; stated income only if none were found.
        income = cash["verified_monthly_income"] or cust["annual_income"] / 12
        result = lending.assess(amount=app["amount"], term=app["term_months"], score=bureau["score"], income=income,
                                debt=round(bureau["monthly_debt_obligations"] + here["monthly_payment"], 2),
                                nsf=cash["nsf_events"], employment=cust["employment_months"], loans=here["loans"],
                                owed=here["principal"])
        checks, tier, apr = result["checks"], result["tier"], result["apr"]
        payment, dti = result["monthly_payment"], result["dti"]
        blockers = [f"Failed: {c['check']} (actual {c['value']})" for c in checks if c["hard"] and not c["passed"]]
        flags = [c["reason"] for c in checks if not c["hard"] and not c["passed"]]
        s.status = "fail" if blockers else ("warn" if flags else "ok")
        s.detail = f"Tier {tier or 'none'}, est. APR {apr:.2%}, payment ${payment:,.2f}/mo, DTI {dti:.1%}"
        s.data = result
    return {"ctx": {"checks": checks, "tier": tier, "apr": apr, "monthly_payment": payment, "dti": dti},
            "flags": flags, "blockers": blockers}


def fraud_screen(state: State) -> dict:
    cid = state["ctx"]["customer"]["id"]
    with step(state, "fraud_screen", "Fraud model: recent account activity", "tool") as s:
        txns = [t for t in service.transactions(s.db, cid, days=30) if t.fraud_score is not None]
        top = max(txns, key=lambda t: t.fraud_score, default=None)
        score = top.fraud_score if top else 0.0
        held = service.held_accounts(s.db, cid)
        s.data = {"max_score_30d": score, "transaction": top.id if top else None, "scored_transactions": len(txns),
                  "held_accounts": held}
        threshold = get_settings().fraud_block_score
        s.status = "warn" if score >= threshold or held else "ok"
        s.detail = f"Highest fraud score in 30 days: {score:.2f} (block threshold {threshold:.2f})" + (
            f"; {', '.join(held)} on hold" if held else "")
    flags = [f"Fraud model score {score:.2f} blocks automated approval"] if score >= threshold else []
    if held:
        flags.append(f"{', '.join(held)} on hold: no automated approval")
    return {"ctx": {"fraud_max_score": score}, "flags": flags}


def cite_policy(state: State) -> dict:
    with step(state, "policy_citations", "Retrieve governing policy sections (RAG)", "rag") as s:
        cites = policy_citations(state, [
            ("DTI limit", "maximum debt-to-income ratio for unsecured personal loans"),
            ("Minimum credit score", "minimum credit score required for a personal loan"),
            ("Approval authority", "loans above $50,000 approval by Senior Credit Officer"),
            ("NSF events", "NSF events in the last 90 days manual review"),
            ("Employment", "minimum continuous employment months"),
        ], "credit-policy")
        s.data = {"citations": cites}
        s.detail = f"{len(cites)} passages from the Consumer Credit Policy"
    return {"citations": cites}


def credit_memo(state: State) -> dict:
    ctx = state["ctx"]
    app, cust = ctx["application"], ctx["customer"]
    blockers, flags = state.get("blockers", []), state.get("flags", [])
    fallback = "decline" if blockers else ("approve_with_review" if flags else "approve")

    def mock():
        strengths = []
        if ctx["bureau"]["score"] >= 700:
            strengths.append(f"Credit score {ctx['bureau']['score']} (Tier {ctx['tier']})")
        if ctx["dti"] <= 0.36:
            strengths.append(f"DTI {ctx['dti']:.1%} is within the 36% standard")
        if cust["employment_months"] >= 24:
            strengths.append(f"{cust['employment_months']} months with {cust['employer']}")
        if ctx["cashflow"]["nsf_events"] == 0:
            strengths.append("No NSF events in the last 90 days")
        return {
            "summary": (f"{cust['name']} requests ${app['amount']:,.0f} over {app['term_months']} months for "
                        f"{app['purpose'].lower()}. Estimated payment ${ctx['monthly_payment']:,.2f}/month at "
                        f"{ctx['apr']:.2%} APR brings DTI to {ctx['dti']:.1%}."),
            "strengths": strengths,
            "concerns": blockers + flags,
            "recommendation": fallback,
        }

    facts = {k: ctx[k] for k in ("application", "bureau", "cashflow", "booked_here", "checks", "tier", "apr", "monthly_payment",
                                  "dti", "fraud_max_score")}
    facts["customer"] = {k: cust[k] for k in ("employment_months", "employer", "annual_income", "state")}
    with step(state, "credit_memo", "Draft credit memo (LLM)", "llm") as s:
        memo = llm().run(
            task="loan_review.credit_memo",
            system=("You are a credit analyst at a consumer lender. Write a concise, factual credit memo from the "
                    "provided facts and policy excerpts only. Do not invent numbers. The recommendation must be "
                    "'decline' if any hard policy check failed, 'approve_with_review' if any other check failed, "
                    "otherwise 'approve'. A human makes the final decision."),
            prompt=f"<facts>{json.dumps(facts, default=str)}</facts>\n"
                   f"<failed_hard_checks>{json.dumps(blockers)}</failed_hard_checks>\n"
                   f"<review_flags>{json.dumps(flags)}</review_flags>\n"
                   f"<policy>{json.dumps([c['text'] for c in state.get('citations', [])])}</policy>",
            schema=MEMO_SCHEMA, mock=mock, db=s.db, actor=state["actor"], role=state["actor_role"],
            resource_id=state["run_id"],
        )
        # The control decision stays in code: the model cannot soften a hard failure.
        if blockers and memo["recommendation"] != "decline":
            memo["recommendation"] = "decline"
        s.data = memo
        s.detail = memo["summary"]
    return {"ctx": {"memo": memo}, "recommendation": memo["recommendation"]}


def route(state: State) -> str:
    return "request_approval" if state.get("blockers") or state.get("flags") else "finalize"


def adverse_action_notice(state: State) -> dict:
    """The principal reasons, from the approved code library, each tied to the check that failed."""
    ctx, ev, claims = state["ctx"], Evidence(), []
    failed = [c for c in ctx["checks"] if not c["passed"]]
    for c in sorted(failed, key=lambda c: not c["hard"]):
        key = "dti" if c["key"].startswith("dti") else c["key"]
        if key not in lending.REASON_CODES or any(x["code"] == lending.REASON_CODES[key][0] for x in claims):
            continue
        code, text = lending.REASON_CODES[key]
        eid = ev.add(c["check"], c["value"], "Credit policy check", f"credit-policy:{c['key']}")
        claims.append({"code": code, "text": text, "evidence": [eid]})
    out = draft(claims[:4], ev.items)
    for claim, source in zip(out["claims"], claims):
        claim["code"] = source["code"]
    return out | {"kind": "adverse_action", "editable": False, "bureau": ctx["bureau"]["bureau"]}


def _approval_request(state: State, db) -> dict:
    app, ctx = state["ctx"]["application"], state["ctx"]
    req = {"amount": app["amount"], "stages": authority.loan_stages(app["amount"])}
    if state.get("blockers"):
        return req | {"action": f"Decline application {app['id']} and send adverse action notice",
                      "draft": adverse_action_notice(state)}
    conditions = []
    if any(c["key"] == "dti_standard" and not c["passed"] for c in ctx["checks"]):
        row = db.get(LoanApplication, app["id"])
        options = lending.compensating_factors(db, row.customer_id, lending.inputs(db, row), ctx["monthly_payment"])
        conditions.append({"key": "factor", "label": "Compensating factor", "options": options, "done": False,
                           "missing": "Select the compensating factor that supports a DTI above 36%"})
    return req | {"action": f"Approve and book ${app['amount']:,.0f} loan for {ctx['customer']['name']}",
                  "conditions": conditions}


def finalize(state: State) -> dict:
    ctx = state["ctx"]
    app = ctx["application"]
    decision = state.get("approval")
    blockers = state.get("blockers", [])
    notice = None
    with step(state, "finalize", "Book loan / record decision (core banking API)", "action") as s:
        application = s.db.get(LoanApplication, app["id"])
        stopped = decision is None and (service.booked_here(s.db, application) != ctx["booked_here"]
                                        or service.held_accounts(s.db, application.customer_id))
        if stopped:  # another loan or a hold landed between the checks and this step
            booking, outcome, status = None, "stopped", "rejected"
            summary = "Stopped at booking: the customer's loans or holds changed. The case can be started again."
        elif decision is None:  # auto-approved within policy
            booking = service.book_loan(s.db, application, ctx["apr"])
            outcome, status, summary = "approved", "completed", (
                f"Auto-approved within policy: ${app['amount']:,.0f} at {ctx['apr']:.2%} APR, "
                f"${booking['monthly_payment']:,.2f}/mo")
        elif blockers:
            if decision["decision"] == "approved":
                application.status = "declined"
                booking, outcome, status = None, "declined", "completed"
                due = (clock.now() + timedelta(days=30)).date().isoformat()
                notice = {"codes": [c["code"] for c in adverse_action_notice(state)["claims"]], "due": due}
                summary = "Declined (" + "; ".join(blockers) + f"). Adverse action notice due by {due}."
            else:
                booking, outcome, status = None, "returned", "rejected"
                summary = f"Decline not confirmed by {decision['by']}; returned to analyst"
        elif decision["decision"] == "approved":
            booking = service.book_loan(s.db, application, ctx["apr"])
            outcome, status = "approved", "completed"
            summary = f"Approved by {decision['by']}: ${app['amount']:,.0f} booked as {booking['loan_account']}"
        else:
            application.status = "declined"
            booking, outcome, status = None, "declined", "rejected"
            summary = f"Rejected by {decision['by']}: {decision.get('comment') or 'no comment'}"
        s.db.commit()
        s.data = {"outcome": outcome, "booking": booking}
        s.detail = summary
    risk = "high" if blockers else ("medium" if state.get("flags") else "low")
    finish(state, status, summary, {"outcome": outcome, "booking": booking, "memo": ctx.get("memo"), "notice": notice,
                                    "dti": ctx["dti"], "tier": ctx["tier"], "amount": app["amount"]}, risk,
           reopen=outcome in ("stopped", "returned"))
    return {}


@register("loan_review")
def build() -> StateGraph:
    g = StateGraph(State)
    g.add_node("fetch_application", fetch_application)
    g.add_node("bureau_and_cashflow", bureau_and_cashflow)
    g.add_node("credit_checks", credit_checks)
    g.add_node("fraud_screen", fraud_screen)
    g.add_node("cite_policy", cite_policy)
    g.add_node("credit_memo", credit_memo)
    g.add_node("request_approval", approval_node(_approval_request))
    g.add_node("finalize", finalize)
    g.add_edge(START, "fetch_application")
    g.add_edge("fetch_application", "bureau_and_cashflow")
    g.add_edge("bureau_and_cashflow", "credit_checks")
    g.add_edge("credit_checks", "fraud_screen")
    g.add_edge("fraud_screen", "cite_policy")
    g.add_edge("cite_policy", "credit_memo")
    g.add_conditional_edges("credit_memo", route, ["request_approval", "finalize"])
    g.add_edge("request_approval", "finalize")
    g.add_edge("finalize", END)
    return g
