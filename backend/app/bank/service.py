"""Core banking and payments service: the "FinTech APIs" the agents call as tools.

In production these would be adapters to the real core banking system, a payments
processor, a credit bureau and a sanctions screening provider. Here they run against the
synthetic tables, behind the same interface, so workflows and tests exercise real logic.
All read methods return masked customer data (last-4 only); Restricted fields are only
decrypted where a step genuinely needs them, and never leave this module.
"""

from __future__ import annotations

import difflib
import hashlib
import math
import re
import unicodedata
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.fraud.features import History, compute, update, vector
from app.models import (
    Account,
    AccountHold,
    Customer,
    FraudAlert,
    Invoice,
    LoanApplication,
    Payment,
    PurchaseOrder,
    RegulatoryFiling,
    SanctionsEntry,
    Transaction,
    Vendor,
    new_id,
)


class NotFound(KeyError):
    """A record the caller asked for does not exist (the API answers 404)."""

    def __str__(self) -> str:
        return self.args[0] if self.args else "not found"


PRICING_TIERS = [  # (min score, tier, APR used for the payment estimate) - Consumer Credit Policy
    (760, "A", 0.0899),
    (700, "B", 0.1349),
    (640, "C", 0.1999),
]
DEFAULT_APR = 0.2499  # below every tier, for the estimate shown with a decline

# Comprehensively sanctioned (vendor payments policy, section 7): no payment, whatever the name.
PROHIBITED_COUNTRIES = {"CU", "IR", "KP", "SY"}


_aware = clock.aware


# ---------------------------------------------------------------- customers & accounts

def customer_profile(db: Session, customer_id: str) -> dict:
    c = db.get(Customer, customer_id)
    if c is None:
        raise NotFound(f"customer {customer_id} not found")
    accounts = db.execute(select(Account).where(Account.customer_id == customer_id)).scalars().all()
    return {
        "id": c.id,
        "name": c.name,
        "ssn_last4": c.ssn_last4,
        "state": c.state,
        "customer_since": c.customer_since,
        "credit_score": c.credit_score,
        "annual_income": c.annual_income,
        "monthly_debt": c.monthly_debt,
        "employment_months": c.employment_months,
        "employer": c.employer,
        "risk_rating": c.risk_rating,
        "pep": c.pep,
        "accounts": [{"id": a.id, "kind": a.kind, "last4": a.number_last4, "balance": round(a.balance, 2),
                      "status": a.status} for a in accounts],
    }


def transactions(db: Session, customer_id: str, days: int = 90, limit: int | None = None) -> list[Transaction]:
    since = clock.now() - timedelta(days=days)
    q = (select(Transaction).where(Transaction.customer_id == customer_id, Transaction.ts >= since)
         .order_by(Transaction.ts.desc()))
    if limit:
        q = q.limit(limit)
    return list(db.execute(q).scalars())


def cashflow_summary(db: Session, customer_id: str, days: int = 90) -> dict:
    txns = transactions(db, customer_id, days)
    income = sum(-t.amount for t in txns if t.direction == "credit" and t.category == "income")
    spend = sum(t.amount for t in txns if t.direction == "debit")
    nsf = sum(1 for t in txns if t.nsf)
    by_cat: dict[str, float] = {}
    for t in txns:
        if t.direction == "debit":
            by_cat[t.category] = by_cat.get(t.category, 0) + t.amount
    return {
        "days": days,
        "transactions": len(txns),
        "verified_monthly_income": round(income / (days / 30), 2),
        "monthly_spend": round(spend / (days / 30), 2),
        "nsf_events": nsf,
        "top_categories": sorted(({"category": k, "amount": round(v, 2)} for k, v in by_cat.items()),
                                 key=lambda d: -d["amount"])[:5],
    }


def held_accounts(db: Session, customer_id: str) -> list[str]:
    return list(db.execute(select(AccountHold.account_id).join(Account, Account.id == AccountHold.account_id)
                           .where(Account.customer_id == customer_id, AccountHold.released_at.is_(None))
                           .distinct().order_by(AccountHold.account_id)).scalars())


# ---------------------------------------------------------------- credit

def pricing_tier(score: int) -> tuple[str, float] | None:
    for minimum, tier, apr in PRICING_TIERS:
        if score >= minimum:
            return tier, apr
    return None


def monthly_payment(amount: float, apr: float, months: int) -> float:
    r = apr / 12
    return amount * r / (1 - (1 + r) ** -months)


def credit_bureau_pull(db: Session, customer_id: str) -> dict:
    """Soft pull from the (simulated) credit bureau."""
    c = db.get(Customer, customer_id)
    return {"bureau": "Simulated Bureau", "score": c.credit_score, "monthly_debt_obligations": c.monthly_debt,
            "pulled_at": clock.now().isoformat()}


def booked_here(db: Session, application: LoanApplication) -> dict:
    """The customer's other open loans with us. The bureau hears about them weeks later, so without
    this the next application is judged as if they did not exist. The rate is the one of today's score."""
    others = db.execute(select(LoanApplication, Account).join(
        Account, Account.id == func.replace(LoanApplication.id, "LA-", "L-")).where(
        LoanApplication.customer_id == application.customer_id, LoanApplication.id != application.id,
        LoanApplication.status == "approved", Account.status == "open").order_by(LoanApplication.id)).all()
    tier = pricing_tier(db.get(Customer, application.customer_id).credit_score)
    apr = tier[1] if tier else DEFAULT_APR
    return {"loans": len(others), "principal": round(sum(-acct.balance for _, acct in others), 2),
            "monthly_payment": round(sum(monthly_payment(a.amount, apr, a.term_months) for a, _ in others), 2)}


def book_loan(db: Session, application: LoanApplication, apr: float) -> dict:
    """Open the loan account. Safe to repeat: the account id comes from the application, so a
    step that is re-run after a crash finds the loan it already booked."""
    from app.security.crypto import encrypt

    account_id = f"L-{application.id.removeprefix('LA-')}"
    acct = db.get(Account, account_id)
    if acct is None:
        digits = int(hashlib.sha256(f"loan:{application.id}".encode()).hexdigest(), 16) % 10**10
        number = f"88{digits:010d}"
        acct = Account(id=account_id, customer_id=application.customer_id, kind="loan",
                       number_encrypted=encrypt(number), number_last4=number[-4:],
                       balance=-application.amount, opened_at=clock.now().date().isoformat())
        db.add(acct)
    application.status = "approved"
    db.flush()
    return {"loan_account": acct.id, "amount": application.amount, "apr": apr,
            "term_months": application.term_months,
            "monthly_payment": round(monthly_payment(application.amount, apr, application.term_months), 2),
            "disbursement": "scheduled to checking account"}


# ---------------------------------------------------------------- fraud

def score_transaction(db: Session, txn: Transaction) -> dict:
    """Real-time fraud score + explanation using the customer's prior 30 days."""
    from app.fraud.model import load

    history = History()
    prior = db.execute(
        select(Transaction).where(Transaction.customer_id == txn.customer_id, Transaction.direction == "debit",
                                  Transaction.ts < txn.ts, Transaction.ts >= txn.ts - timedelta(days=30),
                                  Transaction.id != txn.id).order_by(Transaction.ts)
    ).scalars()
    for p in prior:
        update(history, _aware(p.ts), p.amount, p.merchant, p.country)
    feats = compute(history, _aware(txn.ts), txn.amount, txn.merchant, txn.category, txn.channel, txn.country,
                    txn.new_device)
    model = load()
    explanation = model.explain(vector(feats))
    return {"score": explanation["score"], "features": feats, **explanation}


def _decide(db: Session, txn: Transaction, result: dict) -> dict:
    """The fraud policy's decision, except that nothing leaves an account on hold."""
    from app.fraud import policy as fraud_policy

    policy, held = fraud_policy.active(db), txn.account_id in held_accounts(db, txn.customer_id)
    decision = fraud_policy.decide(policy, result["score"], txn.amount)
    return result | {"suspicious": decision != "allow", "decision": "block" if held else decision, "on_hold": held,
                     "policy_version": policy.version}


def ingest_transaction(db: Session, data: dict,
                       idempotency_key: str | None = None) -> tuple[Transaction, dict, FraudAlert | None]:
    """Ingest one card transaction, score it in real time, raise an alert if needed.

    Card processors redeliver webhooks: the same idempotency key returns the transaction and
    alert that already exist instead of counting the purchase twice."""
    if idempotency_key:
        seen = db.execute(select(Transaction).where(Transaction.idempotency_key == idempotency_key)).scalar_one_or_none()
        if seen is not None:
            alert = db.execute(select(FraudAlert).where(FraudAlert.transaction_id == seen.id)).scalar_one_or_none()
            return seen, _decide(db, seen, score_transaction(db, seen)), alert
    acct = db.get(Account, data["account_id"])
    if acct is None:
        raise NotFound("account not found")
    txn = Transaction(
        id=f"T{new_id()[:11].upper()}", account_id=acct.id, customer_id=acct.customer_id,
        ts=_aware(data.get("ts") or clock.now()), amount=float(data["amount"]), direction="debit",
        merchant=data["merchant"], category=data.get("category", "shopping"),
        channel=data.get("channel", "online"), country=data.get("country", "US"),
        new_device=bool(data.get("new_device", False)), idempotency_key=idempotency_key,
    )
    db.add(txn)
    try:
        db.flush()
    except IntegrityError:  # the same delivery arrived twice at the same moment
        db.rollback()
        return ingest_transaction(db, data, idempotency_key)
    result = _decide(db, txn, score_transaction(db, txn))
    txn.fraud_score = result["score"]
    alert = None
    if result["suspicious"]:
        alert = FraudAlert(transaction_id=txn.id, customer_id=txn.customer_id, score=result["score"],
                           contributions=result["contributions"])
        db.add(alert)
    db.commit()
    return txn, result, alert


# ---------------------------------------------------------------- payables

# Letters that do not come apart into a Latin letter and an accent.
LATIN = str.maketrans({
    "ł": "l", "ø": "o", "đ": "d", "ð": "d", "þ": "th", "æ": "ae", "œ": "oe", "ı": "i", "ħ": "h",
    **dict(zip("абвгдезийклмнопрстуфыэіїґ", "abvgdezijklmnoprstufyeiig")),
    "ж": "zh", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ь": "", "ю": "yu", "я": "ya",
    "є": "ie", "ј": "j", "љ": "lj", "њ": "nj", "ћ": "c", "ђ": "dj", "џ": "dz",
    **dict(zip("αβγδεζηικλμνξοπρσςτυω", "avgdeziiklmnxoprsstyo")), "θ": "th", "φ": "f", "χ": "ch", "ψ": "ps",
})


def _latin(text: str) -> str:
    """Lower case without accents, Cyrillic and Greek letter by letter in Latin."""
    parts = unicodedata.normalize("NFKD", text.casefold())
    return "".join(c for c in parts if not unicodedata.combining(c)).translate(LATIN)


def _normalize(name: str) -> str:
    name = re.sub(r"\b(llc|ltd|inc|co|corp|corporation|limited|fze|gmbh|sa|plc|the)\b\.?", " ", _latin(name))
    name = re.sub(r"[^a-z0-9 ]", " ", name)
    return " ".join(name.split())


def sanctions_screen(db: Session, name: str, country: str | None = None) -> dict:
    """Fuzzy name screening against the (synthetic) sanctions list. A name in a script that cannot be
    compared with the list is never a pass: Compliance has to look at it."""
    target, unreadable = _normalize(name), any(c.isalpha() and not c.isascii() for c in _latin(name))
    best = {"score": 0.0, "entry": None}
    for e in db.execute(select(SanctionsEntry)).scalars():
        cand = _normalize(e.name)
        seq = max(difflib.SequenceMatcher(None, a, b).ratio() for a, b in (
            (target, cand), (" ".join(sorted(target.split())), " ".join(sorted(cand.split())))))
        a, b = set(target.split()), set(cand.split())
        token = len(a & b) / max(1, len(a | b))
        score = max(seq, 0.5 * seq + 0.5 * token)
        if country and country == e.country:
            score = min(1.0, score + 0.03)
        if score > best["score"]:
            best = {"score": round(score, 3), "entry": {"name": e.name, "country": e.country, "program": e.program}}
    threshold = get_settings().sanctions_match_threshold
    return {"screened_name": name, "best_match": best["entry"], "match_score": best["score"],
            "threshold": threshold, "potential_hit": best["score"] >= threshold or unreadable, "unreadable": unreadable,
            "prohibited_country": country if country in PROHIBITED_COUNTRIES else None,
            "provider": "Simulated sanctions screening"}


def three_way_match(db: Session, invoice: Invoice) -> dict:
    """Against what is left of the purchase order: invoices already paid on it count."""
    po = db.get(PurchaseOrder, invoice.po_id) if invoice.po_id else None
    if po is None:
        return {"matched": False, "reason": "no purchase order on file", "po": None}
    billed = sum(db.execute(select(Invoice.amount).where(Invoice.po_id == po.id, Invoice.id != invoice.id,
                                                         Invoice.status.in_(PAID)).order_by(Invoice.id)).scalars())
    diff = billed + invoice.amount - po.amount
    tolerance = min(0.02 * po.amount, 250.0)
    within = abs(diff) <= tolerance
    if po.vendor_id != invoice.vendor_id:
        reason = f"{po.id} belongs to another vendor"
    elif not within:
        reason = (f"${billed:,.2f} of the ${po.amount:,.2f} on {po.id} is already billed" if billed
                  else f"amount differs from PO by ${abs(diff):,.2f} (tolerance ${tolerance:,.2f})")
    else:
        reason = None if po.goods_received else "goods receipt missing"
    return {
        "matched": reason is None,
        "po": {"id": po.id, "amount": po.amount, "description": po.description, "goods_received": po.goods_received},
        "billed": round(billed, 2),
        "difference": round(diff, 2),
        "tolerance": round(tolerance, 2),
        "within_tolerance": within,
        "reason": reason,
    }


PAID = ("scheduled", "paid")


def _number_groups(number: str) -> list[str]:
    return re.findall(r"\d+|[^\W\d_]+", unicodedata.normalize("NFKC", number).upper())


def normalize_invoice_number(number: str) -> str:
    """Policy section 6: compare without spaces, dashes and leading zeros."""
    return "".join(g.lstrip("0") for g in _number_groups(number))


def same_invoice_number(a: str, b: str) -> bool:
    """Zeros also lead inside a number written with dashes, so "2026-0118" is the same as both
    "2026-118" and "20260118"."""
    def joined(number: str) -> str:
        return normalize_invoice_number("".join(_number_groups(number)))

    return normalize_invoice_number(a) == normalize_invoice_number(b) or joined(a) == joined(b)


def duplicate_check(db: Session, invoice: Invoice, paid_only: bool = False) -> dict:
    """Of several copies the one that came first goes through, and any that was paid, blocked or turned
    down by a person ends the matter. A copy that was itself refused as a duplicate does not count:
    otherwise two copies refuse each other and nobody is paid."""
    others = db.execute(select(Invoice).where(Invoice.vendor_id == invoice.vendor_id, Invoice.id != invoice.id,
                                              Invoice.status != "duplicate").order_by(Invoice.id)).scalars().all()
    mine = (invoice.invoice_date, invoice.id)
    others = [i for i in others if i.status in PAID or not paid_only and (
        i.status != "received" or (i.invoice_date, i.id) < mine)]
    inv_date = datetime.fromisoformat(invoice.invoice_date)
    same_number = [i for i in others if same_invoice_number(i.invoice_number, invoice.invoice_number)]
    same_amount = [i for i in others if abs(i.amount - invoice.amount) < 0.01
                   and abs((datetime.fromisoformat(i.invoice_date) - inv_date).days) <= 7]
    dupes = {i.id: i for i in same_number + same_amount}
    return {"duplicate": bool(dupes),
            "matches": [{"id": i.id, "invoice_number": i.invoice_number, "amount": i.amount, "status": i.status}
                        for i in dupes.values()]}


def bank_change_check(vendor: Vendor) -> dict:
    changed = vendor.bank_account_changed_at
    recent = bool(changed) and (clock.now().date() - datetime.fromisoformat(changed).date()).days <= 30
    return {"bank_account_last4": vendor.bank_account_last4, "changed_at": changed, "changed_recently": recent,
            "callback_verified": vendor.callback_verified}


def schedule_payment(db: Session, invoice: Invoice, hold_24h: bool) -> dict:
    """Release one payment per invoice, however often this is called."""
    key = f"invoice:{invoice.id}"
    payment = db.execute(select(Payment).where(Payment.idempotency_key == key)).scalar_one_or_none()
    if payment is None:
        when = (clock.now() + timedelta(days=1 if hold_24h else 0)).date().isoformat()
        payment = Payment(invoice_id=invoice.id, vendor_id=invoice.vendor_id, amount=invoice.amount,
                          status="held" if hold_24h else "scheduled", scheduled_for=when,
                          reference=f"ACH-{new_id()[:8].upper()}", idempotency_key=key)
        db.add(payment)
    invoice.status = "scheduled"
    db.flush()
    return {"payment_id": payment.id, "reference": payment.reference, "amount": payment.amount,
            "status": payment.status, "scheduled_for": payment.scheduled_for}


# ---------------------------------------------------------------- AML

def aml_patterns(db: Session, customer_id: str) -> dict:
    txns = transactions(db, customer_id, days=30)
    cash_in = [t for t in txns if t.category == "cash_deposit"]
    near_threshold = [t for t in cash_in if 8_000 <= -t.amount < 10_000]
    foreign = [t for t in txns if t.country != "US"]
    high_risk = [t for t in txns if t.category in ("crypto", "gift_cards")]
    return {
        "window_days": 30,
        "cash_deposits": len(cash_in),
        "cash_deposits_8k_to_10k": len(near_threshold),
        "cash_deposit_total": round(sum(-t.amount for t in cash_in), 2),
        "structuring_suspected": len(near_threshold) >= 3,
        "foreign_transactions": len(foreign),
        "high_risk_merchant_spend": round(sum(t.amount for t in high_risk), 2),
    }


def file_sar(db: Session, run_id: str, subjects: list[str], narrative: str) -> dict:
    """Submit the SAR to the (simulated) FinCEN-style e-filing gateway, once per run."""
    filing = db.execute(select(RegulatoryFiling).where(RegulatoryFiling.run_id == run_id)).scalar_one_or_none()
    if filing is None:
        now = clock.now()
        filing = RegulatoryFiling(id=f"SAR-{now.year}-{new_id()[:6].upper()}", run_id=run_id, subjects=subjects,
                                  narrative_sha256=hashlib.sha256(narrative.encode()).hexdigest(), submitted_at=now)
        db.add(filing)
        db.flush()
    return {"filing_id": filing.id, "status": "submitted", "customer_id": subjects[0], "subjects": filing.subjects,
            "narrative_sha256": filing.narrative_sha256, "submitted_at": clock.aware(filing.submitted_at).isoformat()}


def fingerprint(db: Session, workflow: str, subject_id: str) -> str | None:
    """Hash of the records an approver is relying on. If it differs when they sign, the
    approval was given for something else."""
    if workflow == "vendor_payment":
        i = db.get(Invoice, subject_id)
        v = db.get(Vendor, i.vendor_id)
        facts = [i.vendor_id, i.po_id, i.invoice_number, i.amount, v.name, v.country, v.bank_account_last4,
                 v.bank_account_changed_at, v.bank_token]
    elif workflow == "loan_review":
        a = db.get(LoanApplication, subject_id)
        c = db.get(Customer, a.customer_id)
        facts = [a.customer_id, a.amount, a.term_months, c.credit_score, c.monthly_debt, c.annual_income,
                 c.employment_months, booked_here(db, a), held_accounts(db, c.id)]
    else:
        return None
    return hashlib.sha256(repr(facts).encode()).hexdigest()


def money(x: float) -> str:
    return f"${x:,.2f}" if not math.isnan(x) else "n/a"
