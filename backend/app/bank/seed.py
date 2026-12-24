"""Seed the demo database: users, the synthetic bank, the document corpus and history.

Everything is generated from fixed seeds, so every fresh start produces the same data.
Demo login credentials live in DEMO_USERS below (test values for local use only; on AWS
users come from Cognito and SEED_DEMO_DATA is false).
"""

from __future__ import annotations

import logging
import random
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.authority import seed_grants
from app.bank import generator as gen
from app.bank.seed_networks import seed_networks
from app.clock import DEMO_START as NOW
from app.fraud.features import featurize_stream, vector
from app.fraud.policy import ensure_first
from app.models import (
    Account,
    Customer,
    FraudAlert,
    Invoice,
    LoanApplication,
    PlatformMeta,
    PurchaseOrder,
    SanctionsEntry,
    Transaction,
    User,
    Vendor,
)
from app.security import audit
from app.security.auth import hash_password
from app.security.crypto import encrypt

log = logging.getLogger(__name__)

DEMO_PASSWORD = "ledgerline-demo"  # local demo only
DEMO_USERS = [
    ("maya.analyst@ledgerline.example", "Maya Okafor", "analyst"),
    ("theo.approver@ledgerline.example", "Theo Lindqvist", "approver"),
    ("ines.admin@ledgerline.example", "Ines Marchetti", "admin"),
    ("nadia.controller@ledgerline.example", "Nadia Brandt", "approver"),
    ("rui.auditor@ledgerline.example", "Rui Tanaka", "auditor"),
]

SANCTIONS = [
    ("Arkon Industrial Supply", "IR", "NPWMD"),
    ("Volkov Maritime Trading FZE", "AE", "RUSSIA-EO14024"),
    ("Golden Crescent Shipping LLC", "SY", "SYRIA"),
    ("Northern Lights Petrochem", "KP", "DPRK3"),
    ("Sable Ridge Mining Corp", "VE", "VENEZUELA-EO13850"),
    ("Kestrel Defense Systems", "RU", "RUSSIA-EO14024"),
    ("Banyan Capital Exchange", "MM", "BURMA-EO14014"),
    ("Orinoco Fuel Partners", "VE", "VENEZUELA"),
]

# (vendor id, name, country, bank changed days ago or None, callback verified)
VENDORS = [
    ("V-201", "Brightline Office Supply", "US", None, True),
    ("V-202", "Cobalt Cloud Hosting", "US", None, True),
    ("V-203", "Meridian Facilities Group", "US", 9, False),
    ("V-204", "Quarry Data Services", "US", None, True),
    ("V-205", "Arcon Industrial Supplies Ltd", "AE", None, True),
    ("V-206", "Harbor Print & Mail", "US", None, True),
    ("V-207", "Tidewater Security Services", "US", None, True),
    ("V-208", "Evergreen Catering Co", "US", 120, True),
    ("V-209", "Summit Legal Partners LLP", "US", None, True),
    ("V-210", "Northwind Courier", "US", None, True),
]

# (invoice id, vendor, po id, po amount, invoice amount, invoice number, received, days ago, story)
INVOICES = [
    ("INV-3001", "V-201", "PO-7001", 1_840.00, 1_840.00, "BOS-55120", True, 3, "clean"),
    ("INV-3002", "V-202", "PO-7002", 24_600.00, 24_600.00, "CCH-2026-1031", True, 2, "over approval limit"),
    ("INV-3003", "V-203", "PO-7003", 8_950.00, 8_950.00, "MFG-88412", True, 1, "bank account changed"),
    ("INV-3004", "V-204", "PO-7004", 6_200.00, 6_890.00, "QDS-4471", True, 4, "amount mismatch"),
    ("INV-3005", "V-205", "PO-7005", 4_300.00, 4_300.00, "ARC-0092", True, 2, "sanctions near-match"),
    ("INV-3006", "V-206", "PO-7006", 2_150.00, 2_150.00, "HPM-1182", True, 6, "clean"),
    ("INV-3007", "V-206", "PO-7006", 2_150.00, 2_150.00, "HPM-1182", True, 1, "duplicate"),
    ("INV-3008", "V-207", "PO-7008", 12_480.00, 12_400.00, "TSS-30-11", True, 3, "over limit, within tolerance"),
    ("INV-3009", "V-208", "PO-7009", 3_275.50, 3_275.50, "EVC-7781", True, 5, "clean"),
    ("INV-3010", "V-209", None, 0, 18_750.00, "SLP-2026-118", True, 2, "no purchase order"),
    ("INV-3011", "V-210", "PO-7011", 960.00, 960.00, "NWC-9912", False, 2, "goods not received"),
    ("INV-3012", "V-204", "PO-7012", 3_400.00, 3_455.00, "QDS-4480", True, 1, "clean, within tolerance"),
    ("INV-3013", "V-202", "PO-7013", 148_000.00, 148_000.00, "CCH-2026-1102", True, 2, "needs two signatures"),
]

# (application id, customer overrides, amount, term, purpose, story)
LOANS = [
    ("LA-5001", dict(credit_score=781, annual_income=118_000, monthly_debt=900, employment_months=66), 15_000, 36,
     "Debt consolidation", "clean tier A"),
    ("LA-5002", dict(credit_score=752, annual_income=164_000, monthly_debt=2_100, employment_months=90), 62_000, 60,
     "Home renovation", "over $50k senior approval"),
    ("LA-5003", dict(credit_score=712, annual_income=69_000, monthly_debt=1_650, employment_months=26), 18_000, 48,
     "Vehicle repair and medical", "DTI between 36% and 43%"),
    ("LA-5004", dict(credit_score=612, annual_income=54_000, monthly_debt=700, employment_months=40), 8_000, 24,
     "Moving expenses", "below minimum score"),
    ("LA-5005", dict(credit_score=688, annual_income=61_000, monthly_debt=650, employment_months=14, nsf_prone=True),
     9_500, 36, "Furniture", "NSF events"),
    ("LA-5006", dict(credit_score=731, annual_income=88_000, monthly_debt=1_100, employment_months=5), 12_000, 36,
     "Wedding", "short employment"),
    ("LA-5007", dict(credit_score=795, annual_income=142_000, monthly_debt=1_300, employment_months=130), 25_000, 48,
     "Debt consolidation", "clean tier A"),
    ("LA-5008", dict(credit_score=744, annual_income=97_000, monthly_debt=1_250, employment_months=40), 20_000, 60,
     "Home improvement", "clean tier B"),
]


def seed_users(db: Session) -> None:
    have = set(db.execute(select(User.email)).scalars())
    for email, name, role in DEMO_USERS:
        if email in have:
            continue
        db.add(User(email=email, name=name, role=role, password_hash=hash_password(DEMO_PASSWORD)))
    db.commit()


def seed_bank(db: Session, n_customers: int = 320) -> None:
    if db.execute(select(func.count()).select_from(Customer)).scalar_one():
        return
    from app.fraud.model import load

    profiles = gen.make_customers(n_customers, seed=2026)
    for i, (app_id, overrides, *_rest) in enumerate(LOANS):
        for key, value in overrides.items():
            setattr(profiles[i], key, value)
    structuring = profiles[len(LOANS)]  # one customer shows a cash structuring pattern
    txns = gen.generate_activity(profiles, days=90, seed=2026, end=NOW - timedelta(hours=10))
    txns += gen.add_structuring(structuring, NOW, seed=7)
    txns.sort(key=lambda t: t.ts)

    rng = random.Random(99)
    for p in profiles:
        risk = "medium" if p.credit_score < 650 else "low"
        if p is structuring:
            risk = "high"
        db.add(Customer(
            id=p.id, name=p.name, email=p.email, phone=p.phone, dob=p.dob,
            ssn_encrypted=encrypt(p.ssn), ssn_last4=p.ssn[-4:], address=p.address, state=p.state,
            credit_score=p.credit_score, annual_income=p.annual_income, monthly_debt=p.monthly_debt,
            employment_months=p.employment_months, employer=p.employer, risk_rating=risk, pep=False,
            customer_since=p.customer_since,
        ))
        for kind, balance in (("checking", rng.uniform(400, 14_000)), ("card", -rng.uniform(0, 3_500)),
                              ("savings", rng.uniform(0, 40_000))):
            number = f"{rng.randint(10**9, 10**10 - 1)}"
            db.add(Account(id=f"A-{p.id[2:]}-{kind[:2].upper()}", customer_id=p.id, kind=kind,
                           number_encrypted=encrypt(number), number_last4=number[-4:], balance=round(balance, 2),
                           opened_at=p.customer_since))
    db.flush()

    model = load()
    feats = featurize_stream(txns)
    debit_idx = [i for i, f in enumerate(feats) if f is not None]
    scores = model.score([vector(feats[i]) for i in debit_idx])
    score_of = dict(zip(debit_idx, scores))
    rows = []
    for i, t in enumerate(txns):
        kind = "checking" if t.account_kind == "checking" else "card"
        rows.append(dict(
            id=t.id, account_id=f"A-{t.customer_id[2:]}-{kind[:2].upper()}", customer_id=t.customer_id, ts=t.ts,
            amount=t.amount, direction=t.direction, merchant=t.merchant, category=t.category, channel=t.channel,
            country=t.country, new_device=t.new_device, nsf=t.nsf, is_fraud=t.is_fraud,
            fraud_score=round(float(score_of[i]), 4) if i in score_of else None,
        ))
    db.execute(Transaction.__table__.insert(), rows)

    # Alerts for the last 30 days above the model's alert threshold.
    cutoff = NOW - timedelta(days=30)
    for i in debit_idx:
        t = txns[i]
        if score_of[i] >= model.alert_threshold and t.ts >= cutoff:
            exp = model.explain(vector(feats[i]))
            db.add(FraudAlert(transaction_id=t.id, customer_id=t.customer_id, score=round(float(score_of[i]), 4),
                              contributions=exp["contributions"], created_at=t.ts))
    # The structuring pattern is an AML alert even though each deposit looks normal.
    first_deposit = next(t for t in txns if t.customer_id == structuring.id and t.category == "cash_deposit")
    db.add(FraudAlert(id="AML-STRUCT1", transaction_id=first_deposit.id, customer_id=structuring.id, score=0.91,
                      contributions=[{"feature": "structuring", "label": "Cash deposits just under $10,000",
                                      "value": 5, "contribution": 2.4}], created_at=first_deposit.ts))

    for app_id, _o, amount, term, purpose, _story in LOANS:
        idx = int(app_id[-1]) - 1
        db.add(LoanApplication(id=app_id, customer_id=profiles[idx].id, amount=amount, term_months=term,
                               purpose=purpose, submitted_at=(NOW - timedelta(days=idx % 4)).date().isoformat()))

    for name, country, program in SANCTIONS:
        db.add(SanctionsEntry(name=name, country=country, program=program))
    for vid, name, country, changed, verified in VENDORS:
        db.add(Vendor(id=vid, name=name, country=country, phone=f"(415) 555-{rng.randint(1000, 9999)}",
                      bank_account_last4=f"{rng.randint(1000, 9999)}",
                      bank_account_changed_at=(NOW - timedelta(days=changed)).date().isoformat() if changed else None,
                      callback_verified=verified))
    db.flush()
    pos_added = set()
    for inv_id, vid, po_id, po_amount, amount, number, received, days_ago, _story in INVOICES:
        if po_id and po_id not in pos_added:
            db.add(PurchaseOrder(id=po_id, vendor_id=vid, amount=po_amount,
                                 description=f"Services and supplies per master agreement ({po_id})",
                                 goods_received=received))
            pos_added.add(po_id)
        vendor_name = next(v[1] for v in VENDORS if v[0] == vid)
        date = (NOW - timedelta(days=days_ago)).date()
        status = "paid" if inv_id == "INV-3006" else "received"
        db.add(Invoice(
            id=inv_id, vendor_id=vid, po_id=po_id, invoice_number=number, amount=amount,
            invoice_date=date.isoformat(), due_date=(date + timedelta(days=30)).isoformat(), status=status,
            raw_text=(f"INVOICE\nFrom: {vendor_name}\nInvoice No: {number}\nDate: {date.isoformat()}\n"
                      f"PO Reference: {po_id or 'n/a'}\nAmount Due: ${amount:,.2f}\nTerms: Net 30\n"
                      f"Remit to account ending {rng.randint(1000, 9999)}\nQuestions: billing@{vid.lower()}.example"),
        ))
    db.commit()


def seed_documents(db: Session) -> None:
    from app.models import Document
    from app.rag.ingest import ingest_corpus

    if db.execute(select(func.count()).select_from(Document)).scalar_one():
        return
    from app.models import set_clock

    set_clock(NOW - timedelta(days=31))  # the corpus predates the demo history
    try:
        n = ingest_corpus(db)
        audit.record(db, actor="system", role="system", action="documents.ingest_corpus",
                     resource_type="document", details={"files": n})
    finally:
        set_clock(None)


def start_demo_clock(db: Session) -> None:
    """The demo opens on DEMO_START and ticks in real time from the moment it was seeded."""
    meta = db.get(PlatformMeta, "demo_clock")
    if meta is None:
        meta = PlatformMeta(key="demo_clock", value={"seeded_at": clock.wall().isoformat()})
        db.add(meta)
        db.commit()
    clock.set_offset(NOW - datetime.fromisoformat(meta.value["seeded_at"]))


def seed_all(db: Session) -> None:
    start_demo_clock(db)
    seed_users(db)
    seed_grants(db)
    seed_bank(db)
    seed_networks(db)
    if db.get(PlatformMeta, "fraud_labels_through") is None:
        db.add(PlatformMeta(key="fraud_labels_through", value={"ts": (NOW - timedelta(hours=10)).isoformat()}))
        db.commit()
    ensure_first(db)
    seed_documents(db)
    from app.workflows.history import seed_history

    seed_history(db)
