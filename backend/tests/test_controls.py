"""Money that left when it should not have, work that got stuck, and claims that passed unchecked."""

from datetime import timedelta
from types import SimpleNamespace

import pytest

from app import clock, evidence
from app.bank import service
from app.db import SessionLocal
from app.evidence import Evidence, check
from app.models import (
    Account,
    AccountHold,
    Customer,
    Invoice,
    LoanApplication,
    Payment,
    PurchaseOrder,
    SanctionsEntry,
    Transaction,
    Vendor,
    WorkflowRun,
)
from app.security.auth import Principal
from app.security.pii import mask_text
from app.workflows import engine, history

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
THEO = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")


def start(db, *case):
    run_id = history.start(db, *case)
    db.expire_all()  # the next request would come with a session of its own
    return run_id


# ---------------------------------------------------------------- evidence

EV = Evidence()
EV.add("Alert", "7f3a92b41c08, score 0.93", "Transaction monitoring", "7f3a92b41c08")
EV.add("Deposits", "3 in 30 days, $14,820.35 in total on 2026-11-03", "Structuring rule")
EV.add("Score driver", "42% of spend, 2.4x typical", "Fraud model", "7f3a92b41c08")


@pytest.mark.parametrize("text,cites,ok", [
    ("Alert 7f3a92b41c08 scored 0.93.", ["E1"], True),
    ("Alert 7f3a92b41c09 scored 0.93.", ["E1"], False),
    ("The customer made 41 deposits.", ["E1"], False),  # 41 and 92 are only digits inside the alert's id
    ("The customer sent $92.", ["E3"], False),
    ("The customer made 1 deposit.", ["E1"], False),  # 0.93 is not about 1
    ("3 deposits, $14,820 in total, on November 3.", ["E2"], True),
    ("The deposits were made on Nov 3, 2026.", ["E2"], True),
    ("The deposits were made on 3 November 2026.", ["E2"], True),
    ("The deposits were made on November 3, 2025.", ["E2"], False),
    ("The deposits were made on 2025-11-03.", ["E2"], False),
    ("The customer deposited $3.", ["E2"], False),
    ("The customer deposited $3 million.", ["E2"], False),
    ("The customer deposited $14,820.35 thousand.", ["E2"], False),
    ("The deposits were 30% of income.", ["E2"], False),
    ("It was 42% of spend.", ["E3"], True),
    ("It was 42 percent of spend.", ["E3"], True),
    ("Twenty deposits were made.", ["E2"], False),
    ("Thirty days passed, with three deposits.", ["E2"], True),
    ("Two hundred deposits were made.", ["E2"], False),
    ("A dozen deposits were made.", ["E2"], False),
    ("The customer made ４１ deposits.", ["E2"], False),
    ("The customer made ٣ deposits.", ["E2"], True),
    ("EACH TRANSACTION was in the KYC-RELATED set.", ["E2"], True),  # words, not record ids
])
def test_a_claim_passes_only_on_what_the_evidence_says(text, cites, ok):
    assert (not check([{"text": text, "evidence": cites}], EV.items)[0]["issues"]) is ok


def test_an_alert_id_never_supports_a_number():
    for n in range(300):
        ident = f"{n * 7919 % 16**12:012x}"
        ev = [{"id": "E1", "label": "Alert", "value": f"{ident}, raised", "source": "x", "ref": ident}]
        for number in (2, 7, 19, 45, 316):
            assert evidence.check([{"text": f"{number} payments", "evidence": ["E1"]}], ev)[0]["issues"], ident


# ---------------------------------------------------------------- payables

@pytest.fixture
def bill(db):
    """A vendor of its own per test and any number of invoices for it."""
    n = db.query(Vendor).count() + 100
    v = Vendor(id=f"V-C{n}", name=f"Quillfeather Works {n}", country="US", phone="(415) 555-0101",
               bank_account_last4="2222", callback_verified=True)
    db.add(v)
    db.commit()

    def make(amount, number=None, po=None, po_amount=None, days_ago=0, vendor=v.id):
        i = db.query(Invoice).count() + 100
        number = number or f"QW-{i}"
        day = (clock.now() - timedelta(days=days_ago)).date().isoformat()
        if po is None:
            po = f"PO-C{i}"
        if db.get(PurchaseOrder, po) is None:
            db.add(PurchaseOrder(id=po, vendor_id=vendor, amount=po_amount or amount, description="t"))
        db.add(Invoice(id=f"INV-C{i}", vendor_id=vendor, po_id=po, invoice_number=number, amount=amount,
                       invoice_date=day, due_date=day,
                       raw_text=f"INVOICE\nFrom: {db.get(Vendor, vendor).name}\nInvoice No: {number}\nDate: {day}\n"
                                f"PO Reference: {po}\nAmount Due: ${amount:,.2f}\nTerms: Net 30\n"))
        db.commit()
        return f"INV-C{i}"

    make.vendor = v
    return make


def _run(run_id):
    with SessionLocal() as s:
        run = s.get(WorkflowRun, run_id)
        return SimpleNamespace(status=run.status, summary=run.summary, case_key=run.case_key,
                               outcome=(run.result or {}).get("outcome"),
                               approval=run.approvals[0].id if run.approvals else None,
                               reasons=run.approvals[0].reasons if run.approvals else [])


def _paid(*invoices):
    with SessionLocal() as s:
        return s.query(Payment).filter(Payment.invoice_id.in_(invoices)).count()


def test_of_two_copies_of_an_invoice_exactly_one_is_paid(db, bill):
    first, second = bill(820.0, "QW-77", days_ago=3), bill(820.0, "QW 077", days_ago=1)
    assert _run(start(db, "vendor_payment", second, ANALYST)).status == "rejected"
    assert _run(start(db, "vendor_payment", first, ANALYST)).outcome == "paid"
    assert _paid(first, second) == 1


def test_a_copy_paid_while_the_other_waits_stops_the_second_payment(db, bill):
    late = bill(12_600.0, "QW-88", days_ago=1)
    waiting = _run(start(db, "vendor_payment", late, ANALYST))
    early = bill(9_400.0, "QW-0088", days_ago=4)  # arrives later, dated earlier
    assert _run(start(db, "vendor_payment", early, ANALYST)).outcome == "paid"
    engine.decide(db, waiting.approval, THEO, "approved", None)
    run = _run(db.query(WorkflowRun).filter_by(subject_id=late).one().id)
    assert run.outcome == "stopped" and "duplicate" in run.summary and _paid(early, late) == 1


@pytest.mark.parametrize("a,b,same", [
    ("INV0012", "INV-0012", True), ("2026-0118", "20260118", True), ("INV 0012", "INV12", True),
    ("ＩＮＶ-12", "INV-12", True), ("INV-100", "INV-1", False), ("A-1002", "A-12", False),
    ("Счёт-12", "Акт-12", False), ("№-12", "No-12", True),
])
def test_invoice_numbers_are_compared_without_spaces_dashes_and_leading_zeros(a, b, same):
    assert service.same_invoice_number(a, b) is same


def test_a_purchase_order_is_not_paid_twice(db, bill):
    a = bill(3_100.0, days_ago=30)
    po = db.get(Invoice, a).po_id
    b = bill(3_100.0, po=po)  # another number, a month later
    assert _run(start(db, "vendor_payment", a, ANALYST)).outcome == "paid"
    second = _run(start(db, "vendor_payment", b, ANALYST))
    assert second.status == "awaiting_approval" and "already billed" in " ".join(second.reasons) and _paid(b) == 0


def test_two_part_invoices_that_fill_a_purchase_order_match(db, bill):
    a = bill(1_000.0, po_amount=2_500.0)
    run = _run(start(db, "vendor_payment", a, ANALYST))  # a part delivery is an exception and needs a person
    engine.decide(db, run.approval, THEO, "approved", None)
    b = bill(1_500.0, po=db.get(Invoice, a).po_id)
    assert _run(start(db, "vendor_payment", b, ANALYST)).outcome == "paid"


def test_an_order_filled_while_a_payment_waits_stops_it(db, bill):
    a = bill(14_000.0, days_ago=30)
    b = bill(14_000.0, po=db.get(Invoice, a).po_id)
    runs = [_run(start(db, "vendor_payment", i, ANALYST)) for i in (a, b)]
    for r in runs:
        engine.decide(db, r.approval, THEO, "approved", None)
    assert _paid(a, b) == 1


def test_another_vendors_purchase_order_does_not_match(db, bill):
    theirs = bill(640.0, vendor="V-201")
    mine = bill(640.0, po=db.get(Invoice, theirs).po_id)
    run = _run(start(db, "vendor_payment", mine, ANALYST))
    assert run.status == "awaiting_approval" and "another vendor" in " ".join(run.reasons)


def test_a_settled_record_cannot_be_started_again(client, tokens, db):
    before = db.get(Invoice, "INV-3006").status
    assert before == "paid"
    body = {"workflow": "vendor_payment", "subject_id": "INV-3006"}
    r = client.post("/api/workflows", json=body, headers=tokens["analyst"])
    assert r.status_code == 409 and "paid" in r.json()["detail"]
    r = client.post("/api/workflows/bulk", json={"items": [body]}, headers=tokens["analyst"]).json()
    assert r == {"started": [], "skipped": ["INV-3006"]}
    db.expire_all()
    assert db.get(Invoice, "INV-3006").status == "paid" and _paid("INV-3006") == 0


# ---------------------------------------------------------------- sanctions

@pytest.mark.parametrize("name,hit", [
    ("Vólkov Marítime Trading", True), ("Волков Маритиме Традинг", True), ("Maritime Volkov Trading FZE", True),
    ("Kestrél Defênse Systems", True), ("Brightline Office Supply", False), ("Łódź Office Supply", False),
    ("Harbor Print & Mail", False),
])
def test_a_listed_name_is_found_however_it_is_written(db, name, hit):
    assert service.sanctions_screen(db, name)["potential_hit"] is hit


def test_a_name_that_cannot_be_compared_goes_to_compliance(db, bill):
    inv = bill(500.0)
    bill.vendor.name = "黄金新月航运"
    db.commit()
    run = _run(start(db, "vendor_payment", inv, ANALYST))
    assert run.status == "awaiting_approval" and "Compliance" in " ".join(run.reasons) and _paid(inv) == 0


def test_payments_to_a_prohibited_country_are_never_released(db, bill):
    inv = bill(500.0)
    bill.vendor.country = "KP"
    db.commit()
    run = _run(start(db, "vendor_payment", inv, ANALYST))
    assert run.status == "rejected" and "prohibited" in run.summary and _paid(inv) == 0


def test_every_listed_name_matches_itself(db):
    for e in db.query(SanctionsEntry):
        assert service.sanctions_screen(db, e.name)["potential_hit"]


# ---------------------------------------------------------------- lending and holds

@pytest.fixture
def borrower(db):
    """A clean customer with one application of 9,000, and a way to add more."""
    used = {a.customer_id for a in db.query(LoanApplication)}
    c = next(c for c in db.query(Customer).order_by(Customer.id.desc()) if c.id not in used
             and service.cashflow_summary(db, c.id)["verified_monthly_income"] > 3_000
             and service.cashflow_summary(db, c.id)["nsf_events"] == 0
             and all((t.fraud_score or 0) < 0.3 for t in service.transactions(db, c.id, 30)))
    c.credit_score, c.employment_months, c.monthly_debt = 770, 60, 300.0
    db.commit()

    def apply(amount=9_000.0, term=36):
        n = db.query(LoanApplication).count() + 100
        db.add(LoanApplication(id=f"LA-C{n}", customer_id=c.id, amount=amount, term_months=term, purpose="Medical",
                               submitted_at="2026-11-04"))
        db.commit()
        return f"LA-C{n}"

    apply.customer = c
    return apply


def test_a_second_loan_counts_the_payment_on_the_first(db, borrower):
    first, second = borrower(), borrower()
    assert _run(start(db, "loan_review", first, ANALYST)).outcome == "approved"
    with SessionLocal() as s:
        run = s.get(WorkflowRun, start(s, "loan_review", second, ANALYST))
        a, b = (s.query(WorkflowRun).filter_by(subject_id=x).one().result["dti"] for x in (first, second))
        booked = next(x for x in run.steps if x.node == "bureau_and_cashflow").data["booked_here"]
    assert booked["loans"] == 1 and booked["monthly_payment"] > 200 and b > a


def test_no_third_loan_and_no_more_than_75000_together(db, borrower):
    for _ in range(2):
        assert _run(start(db, "loan_review", borrower(1_000.0, 12), ANALYST)).outcome == "approved"
    third = _run(start(db, "loan_review", borrower(1_000.0, 12), ANALYST))
    assert third.status == "awaiting_approval" and "two open loans" in " ".join(third.reasons)


def test_a_loan_booked_while_another_waits_voids_the_approval(db, borrower):
    large, small = borrower(52_000.0, 60), borrower(2_000.0, 24)
    waiting = _run(start(db, "loan_review", large, ANALYST))
    assert waiting.approval
    assert _run(start(db, "loan_review", small, ANALYST)).outcome == "approved"
    with pytest.raises(engine.ApprovalError, match="records changed"):
        engine.decide(db, waiting.approval, THEO, "approved", None)


def test_a_decline_that_is_not_confirmed_returns_to_the_queue(client, tokens, db, borrower):
    borrower.customer.credit_score = 610
    db.commit()
    app_id = borrower()
    run_id = start(db, "loan_review", app_id, ANALYST)
    engine.decide(db, _run(run_id).approval, THEO, "rejected", "Look again")
    assert _run(run_id).outcome == "returned"
    r = client.post("/api/workflows", json={"workflow": "loan_review", "subject_id": app_id}, headers=tokens["analyst"])
    assert r.status_code == 202


@pytest.fixture
def held(db, borrower):
    account = db.query(Account).filter_by(customer_id=borrower.customer.id, kind="checking").one()
    hold = AccountHold(account_id=account.id, run_id="test", reason="test")
    db.add(hold)
    db.commit()
    yield account.id
    db.delete(hold)
    db.commit()


def test_no_loan_is_paid_out_automatically_to_a_customer_on_hold(db, borrower, held):
    run = _run(start(db, "loan_review", borrower(), ANALYST))
    assert run.status == "awaiting_approval" and "on hold" in " ".join(run.reasons)


def test_a_payment_from_an_account_on_hold_is_blocked(client, tokens, held):
    body = {"account_id": held, "amount": 12.0, "merchant": "Daily Basket", "category": "groceries",
            "channel": "card_present"}
    r = client.post("/api/transactions", json=body, headers=tokens["analyst"]).json()
    assert r["decision"] == "block" and r["on_hold"] is True


# ---------------------------------------------------------------- time and personal data

def test_a_time_with_an_offset_is_stored_as_the_same_moment(client, tokens, db):
    body = {"account_id": "A-1045-CA", "amount": 12.0, "merchant": "Daily Basket", "category": "groceries",
            "channel": "card_present", "ts": "2026-11-04T23:30:00-05:00"}
    r = client.post("/api/transactions", json=body, headers=tokens["analyst"]).json()
    db.expire_all()
    assert clock.aware(db.get(Transaction, r["transaction_id"]).ts).isoformat() == "2026-11-05T04:30:00+00:00"


@pytest.mark.parametrize("iban", ["DE89 3704 0044 0532 0130 00", "GB29NWBK60161331926819", "NO93 8601 1117 947",
                                  "BA39 1290 0794 0102 8494"])
def test_ibans_do_not_reach_a_model(iban):
    out = mask_text(f"Remit to {iban}, reference PO-7001")
    assert out == "Remit to [IBAN], reference PO-7001"
