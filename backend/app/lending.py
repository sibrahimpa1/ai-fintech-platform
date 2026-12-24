"""Credit policy arithmetic: the checks a loan has to pass, how it holds up under stress, and
the largest offer that would pass. One implementation, used by the workflow and the simulator,
so what an analyst tries out is what the workflow decides.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.bank import service
from app.config import get_settings
from app.models import Account, Customer, LoanApplication

MIN_AMOUNT, MAX_AMOUNT = 1_000, 75_000
TERMS = (12, 24, 36, 48, 60)
MAX_LOANS = 2
MIN_SCORE, MAX_DTI, STANDARD_DTI, MAX_NSF, MIN_EMPLOYMENT = 640, 0.43, 0.36, 3, 6
INCOME_SHOCKS = (0.0, 0.1, 0.2, 0.3)
DEBT_SHOCKS = (0.0, 0.1, 0.25, 0.5)

# Adverse action reasons (credit policy, section 8: approved codes only, at most four).
REASON_CODES = {
    "score": ("R01", "Credit score below the minimum"),
    "dti": ("R02", "Debt payments too high in relation to income"),
    "amount": ("R03", "Requested amount outside the product limits"),
    "nsf": ("R04", "Insufficient funds on recent account activity"),
    "employment": ("R05", "Length of employment"),
    "term": ("R06", "Requested term not available for this amount"),
    "exposure": ("R07", "Amount of credit already open with us"),
}


def assess(*, amount: float, term: int, score: int, income: float, debt: float, nsf: int, employment: int,
           loans: int = 0, owed: float = 0.0) -> dict:
    """Every credit policy check for one offer. `income` and `debt` are monthly; `loans` and `owed` are the
    customer's other open loans with us, whose payments are part of `debt`."""
    limit = get_settings().loan_auto_approve_limit
    tier = service.pricing_tier(score)
    apr = tier[1] if tier else service.DEFAULT_APR
    payment = service.monthly_payment(amount, apr, term)
    dti = (debt + payment) / income if income > 0 else 9.99
    term_ok = term in TERMS and (amount > 5_000 or term <= 36)
    checks = [
        {"key": "amount", "check": "Loan amount within $1,000-$75,000", "value": f"${amount:,.0f}",
         "passed": MIN_AMOUNT <= amount <= MAX_AMOUNT, "hard": True},
        {"key": "score", "check": "Credit score at least 640", "value": str(score), "passed": score >= MIN_SCORE,
         "hard": True},
        {"key": "exposure", "check": "At most two open loans and $75,000 together",
         "value": f"{loans + 1} {'loan' if loans == 0 else 'loans'}, ${owed + amount:,.0f}",
         "passed": loans == 0 or (loans < MAX_LOANS and owed + amount <= MAX_AMOUNT), "hard": True},
        {"key": "dti", "check": "DTI at most 43%", "value": f"{dti:.1%}", "passed": dti <= MAX_DTI, "hard": True},
        {"key": "dti_standard", "check": "DTI at most 36% (else compensating factors)", "value": f"{dti:.1%}",
         "passed": dti <= STANDARD_DTI, "hard": False,
         "reason": f"DTI {dti:.1%} is between 36% and 43%: compensating factors must be documented"},
        {"key": "nsf", "check": "No more than 3 NSF events in 90 days", "value": str(nsf), "passed": nsf <= MAX_NSF,
         "hard": False, "reason": f"{nsf} NSF events in the last 90 days: manual review required"},
        {"key": "employment", "check": "At least 6 months continuous employment", "value": f"{employment} months",
         "passed": employment >= MIN_EMPLOYMENT, "hard": False,
         "reason": f"Only {employment} months of continuous employment (policy minimum 6)"},
        {"key": "term", "check": "Term offered for this amount", "value": f"{term} months", "passed": term_ok,
         "hard": False, "reason": f"{term} months is not a standard term for ${amount:,.0f}"},
        {"key": "auto_limit", "check": f"Amount within automated limit (${limit:,.0f})", "value": f"${amount:,.0f}",
         "passed": amount <= limit, "hard": False,
         "reason": f"Loan above ${limit:,.0f} requires a Senior Credit Officer"},
        {"key": "auto_tier", "check": "Tier A or B above $25,000", "value": f"Tier {tier[0] if tier else 'none'}",
         "passed": amount <= 25_000 or amount > limit or bool(tier and tier[0] in "AB"), "hard": False,
         "reason": "Loans above $25,000 are approved automatically only for Tier A and B"},
    ]
    return {"checks": checks, "tier": tier[0] if tier else None, "apr": apr, "monthly_payment": round(payment, 2),
            "dti": round(dti, 4), "residual": round(income - debt - payment, 2)}


def inputs(db: Session, app: LoanApplication) -> dict:
    c = db.get(Customer, app.customer_id)
    cash, here = service.cashflow_summary(db, app.customer_id, days=90), service.booked_here(db, app)
    return {"score": c.credit_score, "income": cash["verified_monthly_income"] or c.annual_income / 12,
            "debt": round(c.monthly_debt + here["monthly_payment"], 2), "loans": here["loans"], "owed": here["principal"], "nsf": cash["nsf_events"], "employment": c.employment_months,
            "spend": cash["monthly_spend"]}


def _offer(base: dict, amount: float, term: int, **change) -> dict:
    facts = {k: v for k, v in base.items() if k != "spend"} | change
    return assess(amount=amount, term=term, **facts)


def stress(base: dict, amount: float, term: int) -> dict:
    """DTI if income falls and other debt payments rise. The loan itself is fixed-rate, so its own
    payment does not move."""
    grid = []
    for debt_up in DEBT_SHOCKS:
        row = []
        for income_down in INCOME_SHOCKS:
            r = _offer(base, amount, term, income=base["income"] * (1 - income_down), debt=base["debt"] * (1 + debt_up))
            row.append({"dti": r["dti"], "residual": round(r["residual"] - base["spend"], 2),
                        "band": "pass" if r["dti"] <= STANDARD_DTI else "review" if r["dti"] <= MAX_DTI else "fail"})
        grid.append(row)
    offer = _offer(base, amount, term)
    outgoing = base["debt"] + offer["monthly_payment"]
    # Income at which DTI reaches the hard limit.
    room = 1 - (outgoing / MAX_DTI) / base["income"]
    return {"income_shocks": INCOME_SHOCKS, "debt_shocks": DEBT_SHOCKS, "grid": grid,
            "income_drop_to_limit": round(max(0.0, room), 4)}


def best_offer(base: dict, requested: float) -> dict | None:
    """The largest amount, up to the request, that passes every check without an exception. Among
    terms that reach it, the shortest."""
    best = None
    for term in TERMS:
        lo, hi = 0, int(min(requested, MAX_AMOUNT) // 500)
        # Payment, and so DTI, rises with the amount, but the tier rule is a step: test from the top.
        for step in range(hi, lo, -1):
            amount = step * 500
            r = _offer(base, amount, term)
            if amount >= MIN_AMOUNT and all(c["passed"] for c in r["checks"] if c["key"] != "auto_limit"):
                if best is None or amount > best["amount"]:
                    best = {"amount": amount, "term_months": term, "apr": r["apr"], "tier": r["tier"],
                            "monthly_payment": r["monthly_payment"], "dti": r["dti"]}
                break
    return best


def compensating_factors(db: Session, customer_id: str, base: dict, payment: float) -> list[dict]:
    """Credit policy section 4, each with whether the bank's own records support it."""
    accounts = db.execute(select(Account).where(Account.customer_id == customer_id)).scalars().all()
    liquid = sum(a.balance for a in accounts if a.kind in ("checking", "savings") and a.status == "open")
    residual = base["income"] - base["debt"] - payment - base["spend"]
    return [
        {"key": "reserves", "label": "Liquid reserves of 6 payments", "ok": liquid >= 6 * payment,
         "detail": f"${liquid:,.0f} held, ${6 * payment:,.0f} needed"},
        {"key": "score", "label": "Credit score of 720 or higher", "ok": base["score"] >= 720,
         "detail": str(base["score"])},
        {"key": "residual", "label": "Residual income of $2,000 a month", "ok": residual >= 2_000,
         "detail": f"{'-' if residual < 0 else ''}${abs(residual):,.0f} after debts and average spending"},
    ]


def simulate(db: Session, app: LoanApplication, amount: float | None = None, term: int | None = None) -> dict:
    amount, term, base = amount or app.amount, term or app.term_months, inputs(db, app)
    offer = _offer(base, amount, term)
    return {"amount": amount, "term_months": term, "requested": {"amount": app.amount, "term_months": app.term_months},
            "income": round(base["income"], 2), "debt": base["debt"], "spend": base["spend"], **offer,
            "stress": stress(base, amount, term), "best_offer": best_offer(base, app.amount)}
