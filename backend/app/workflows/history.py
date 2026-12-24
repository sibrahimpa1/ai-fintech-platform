"""Generate 30 days of realistic workflow history for the demo dashboard.

Runs the real workflows (offline LLM) over extra synthetic loan applications, invoices and
alerts with the clock set back in time, and has the demo approver decide most of them.
A handful of scenario cases are left pending in the approvals inbox, and the rest of the
scenarios are left untouched so they can be started live from the UI.
"""

from __future__ import annotations

import random
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import authority
from app.clock import DEMO_START as NOW
from app.clock import aware
from app.models import (
    Approval,
    Customer,
    FraudAlert,
    Invoice,
    LoanApplication,
    PurchaseOrder,
    Vendor,
    WorkflowRun,
    set_clock,
)
from app.security.auth import Principal
from app.workflows import conditions, engine

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
APPROVER = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")
ADMIN = Principal("ines.admin@ledgerline.example", "Ines Marchetti", "admin")
CONTROLLER = Principal("nadia.controller@ledgerline.example", "Nadia Brandt", "approver")

# Scenario cases started during seeding and left waiting for a human.
PENDING = [("loan_review", "LA-5002"), ("loan_review", "LA-5003"), ("vendor_payment", "INV-3002"),
           ("vendor_payment", "INV-3003"), ("vendor_payment", "INV-3005"), ("aml_triage", "AML-STRUCT1"), ("vendor_payment", "INV-3013")]


def _extra_subjects(db: Session, rng: random.Random) -> list[tuple[datetime, str, str]]:
    """Cases worked during the last 30 days, each with the time it was started."""
    def some_time():
        return NOW - timedelta(days=30) + timedelta(minutes=rng.randint(0, 29 * 24 * 60))

    customers = db.execute(select(Customer).order_by(Customer.id).offset(20).limit(120)).scalars().all()
    subjects = []
    for i in range(26):
        c = rng.choice(customers)
        amount = rng.choice([4_000, 6_500, 9_000, 12_000, 15_000, 20_000, 25_000, 32_000, 45_000, 58_000])
        app_id, t = f"LA-4{i:03d}", some_time()
        db.add(LoanApplication(id=app_id, customer_id=c.id, amount=amount, term_months=rng.choice([24, 36, 48, 60]),
                               purpose=rng.choice(["Debt consolidation", "Home improvement", "Medical", "Auto repair",
                                                   "Major purchase", "Moving expenses"]),
                               status="submitted", submitted_at=t.date().isoformat()))
        subjects.append((t, "loan_review", app_id))
    vendors = [v for v in db.execute(select(Vendor)).scalars() if v.id != "V-205"]
    for i in range(30):
        v = rng.choice(vendors)
        po_amount = round(rng.choice([rng.uniform(400, 9_000), rng.uniform(9_000, 30_000)]), 2)
        amount = po_amount if rng.random() < 0.85 else round(po_amount * rng.uniform(1.03, 1.12), 2)
        po_id, inv_id = f"PO-6{i:03d}", f"INV-2{i:03d}"
        db.add(PurchaseOrder(id=po_id, vendor_id=v.id, amount=po_amount, description="Recurring services",
                             goods_received=rng.random() > 0.05))
        number = f"{v.id[2:]}-{rng.randint(10000, 99999)}"
        t = some_time()
        date = (t - timedelta(days=rng.randint(1, 5))).date()
        db.add(Invoice(id=inv_id, vendor_id=v.id, po_id=po_id, invoice_number=number, amount=amount,
                       invoice_date=date.isoformat(), due_date=(date + timedelta(days=30)).isoformat(),
                       raw_text=(f"INVOICE\nFrom: {v.name}\nInvoice No: {number}\nDate: {date.isoformat()}\n"
                                 f"PO Reference: {po_id}\nAmount Due: ${amount:,.2f}\nTerms: Net 30\n")))
        subjects.append((t, "vendor_payment", inv_id))
    alerts = db.execute(select(FraudAlert).where(FraudAlert.id != "AML-STRUCT1")
                        .order_by(FraudAlert.created_at)).scalars().all()
    # Alerts are worked within a day or so; those of the last few days are still open.
    subjects += [(aware(a.created_at) + timedelta(minutes=rng.randint(20, 1_500)), "aml_triage", a.id)
                 for a in alerts if aware(a.created_at) < NOW - timedelta(days=4)]
    db.commit()
    return sorted(subjects)


def _title(db: Session, workflow: str, subject_id: str) -> str:
    if workflow == "loan_review":
        app = db.get(LoanApplication, subject_id)
        return f"{app.customer.name}: ${app.amount:,.0f} personal loan"
    if workflow == "vendor_payment":
        inv = db.get(Invoice, subject_id)
        return f"{inv.vendor.name}: invoice {inv.invoice_number} (${inv.amount:,.2f})"
    if workflow == "network_case":
        from app import networks

        network = next((n for n in networks.detect(db) if n["id"] == subject_id), None)
        if network is None:
            raise AttributeError(subject_id)
        return f"{len(network['members'])} linked customers, score {network['score']}"
    alert = db.get(FraudAlert, subject_id)
    t = alert.transaction
    return f"{t.merchant}, {t.country}: score {alert.score:.2f} for {alert.customer_id}"


OPEN = {"loan_review": (LoanApplication, "submitted"), "vendor_payment": (Invoice, "received"), "aml_triage": (FraudAlert, "open")}
SETTLED = {"duplicate": "rejected as a duplicate", "sar_filed": "filed"}


def settled(db: Session, workflow: str, subject_id: str) -> str | None:
    """What became of a record that no longer needs a case: paid, approved, closed."""
    model, waiting = OPEN.get(workflow, (None, None))
    row = model and db.get(model, subject_id)
    return None if row is None or row.status == waiting else SETTLED.get(row.status, row.status.replace("_", " "))


def create(db: Session, workflow: str, subject_id: str, user: Principal) -> WorkflowRun:
    """Take a case that still needs a decision. An invoice that was paid must not be paid again."""
    title = _title(db, workflow, subject_id)
    taken = db.execute(select(WorkflowRun.id).where(WorkflowRun.case_key == engine.case_key(workflow, subject_id))).first()
    if taken is None and (done := settled(db, workflow, subject_id)):
        raise engine.CaseSettled(f"this case is already {done}")
    return engine.create_run(db, workflow, subject_id, user, title)


def start(db: Session, workflow: str, subject_id: str, user: Principal) -> str:
    run = create(db, workflow, subject_id, user)
    engine.drive(run.id, run.lease_token)
    return run.id


def _meet_conditions(db: Session, approval: Approval) -> bool:
    for c in approval.conditions or []:
        option = next((o["key"] for o in c.get("options", []) if o["ok"]), None)
        if c["key"] != "factor" or option is None:
            return False
        conditions.set_factor(db, approval.id, APPROVER, option)
    return True


def seed_history(db: Session) -> None:
    if db.execute(select(func.count()).select_from(WorkflowRun)).scalar_one():
        return
    rng = random.Random(4242)
    subjects = _extra_subjects(db, rng)
    try:
        for t, workflow, subject_id in subjects:
            set_clock(t)
            run_id = start(db, workflow, subject_id, ANALYST)
            db.expire_all()
            approval = db.execute(select(Approval).where(Approval.run_id == run_id)).scalar_one_or_none()
            if approval is not None and approval.status == "pending":
                set_clock(t + timedelta(minutes=rng.randint(12, 300)))
                approve = rng.random() < 0.82
                if approve:
                    approve = _meet_conditions(db, approval)
                decider = next(p for p in (APPROVER, ADMIN, CONTROLLER) if authority.Signer(db, p).check(approval).ok)
                engine.decide(db, approval.id, decider, "approved" if approve else "rejected",
                              None if approve else rng.choice(["Insufficient documentation of income",
                                                               "Vendor could not confirm the bank change",
                                                               "Exception not justified",
                                                               "Not suspicious after manual review"]))
        for i, (workflow, subject_id) in enumerate(PENDING):
            set_clock(NOW - timedelta(hours=20 - i * 3))
            run_id = start(db, workflow, subject_id, ANALYST)
            if subject_id == "INV-3013":  # first of two signatures
                db.expire_all()
                set_clock(NOW - timedelta(hours=1))
                engine.decide(db, db.get(WorkflowRun, run_id).approvals[0].id, APPROVER, "approved", None)
    finally:
        set_clock(None)
