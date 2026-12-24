"""Crashes, retries and races. The rule under test: one case, one decision, one payment."""

import sqlite3
import threading
from datetime import timedelta

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import OperationalError

from app import clock
from app.bank import service
from app.db import SessionLocal
from app.models import Account, Approval, Invoice, LoanApplication, Payment, PurchaseOrder, Transaction, WorkflowRun
from app.security import audit
from app.security.auth import Principal
from app.workflows import engine, vendor_payment
from app.workflows.history import start

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
APPROVER = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")
SECOND = Principal("second.approver@ledgerline.example", "Second Approver", "approver")


@pytest.fixture
def invoice(db):
    """A fresh invoice per call, clean unless the test says otherwise. Amounts differ, because
    the same vendor and amount within 7 days is a duplicate."""

    def make(amount=None, number=None, vendor="V-201"):
        n = db.query(Invoice).count() + 9000
        amount = amount or float(n - 7000)
        inv_id, po_id = f"INV-{n}", f"PO-{n}"
        number = number or f"REL-{n}"
        today = clock.now().date().isoformat()
        db.add(PurchaseOrder(id=po_id, vendor_id=vendor, amount=amount, description="test"))
        db.add(Invoice(id=inv_id, vendor_id=vendor, po_id=po_id, invoice_number=number, amount=amount,
                       invoice_date=today, due_date=today,
                       raw_text=f"INVOICE\nFrom: {db.get(service.Vendor, vendor).name}\nInvoice No: {number}\n"
                                f"Date: {today}\nPO Reference: {po_id}\nAmount Due: ${amount:,.2f}\nTerms: Net 30\n"))
        db.commit()
        return inv_id

    return make


def _payments(inv_id):
    with SessionLocal() as db:
        return db.query(Payment).filter(Payment.invoice_id == inv_id).count()


def _run(run_id):
    with SessionLocal() as db:
        return db.get(WorkflowRun, run_id)


def _lapse(run_id):
    with SessionLocal() as db:
        db.get(WorkflowRun, run_id).lease_until = clock.wall() - timedelta(seconds=1)
        db.commit()


def test_two_approvers_at_once_make_one_decision(db, invoice):
    inv = invoice(amount=15_000 + db.query(Invoice).count())
    run_id = start(db, "vendor_payment", inv, ANALYST)
    db.expire_all()
    approval_id = db.get(WorkflowRun, run_id).approvals[0].id
    gate, results = threading.Barrier(2), []

    def click(user, decision):
        with SessionLocal() as s:
            s.get(Approval, approval_id)  # both have the page open and see "pending"
            gate.wait()
            try:
                engine.decide(s, approval_id, user, decision, "at the same moment")
                results.append("ok")
            except engine.ApprovalError as e:
                results.append(e.status)

    threads = [threading.Thread(target=click, args=a) for a in ((APPROVER, "approved"), (SECOND, "approved"))]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results, key=str) == [409, "ok"]
    assert _payments(inv) == 1 and _run(run_id).status == "completed"


def test_starting_a_case_twice_at_once_creates_one_run(db, invoice):
    inv, gate, results = invoice(), threading.Barrier(2), []

    def go():
        with SessionLocal() as s:
            gate.wait()
            try:
                engine.create_run(s, "vendor_payment", inv, ANALYST, "t")
                results.append("ok")
            except engine.CaseBusy:
                results.append("busy")

    threads = [threading.Thread(target=go) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results) == ["busy", "ok"]


def test_crash_after_the_payment_was_made_does_not_pay_twice(db, invoice, monkeypatch):
    inv = invoice()
    real = vendor_payment.finish

    def die(*a, **k):  # the payment is committed, the process dies before the step is checkpointed
        raise KeyboardInterrupt

    monkeypatch.setattr(vendor_payment, "finish", die)
    with pytest.raises(KeyboardInterrupt):
        start(db, "vendor_payment", inv, ANALYST)
    run_id = db.query(WorkflowRun).filter(WorkflowRun.subject_id == inv).one().id
    assert _payments(inv) == 1 and _run(run_id).status == "running"

    monkeypatch.setattr(vendor_payment, "finish", real)
    engine.recover()
    assert _run(run_id).status == "running"  # the lease has not lapsed, nobody else may touch it
    _lapse(run_id)
    engine.recover()
    assert _run(run_id).status == "completed" and _payments(inv) == 1


def test_crash_between_decision_and_resume_is_recovered(db, invoice, monkeypatch):
    inv = invoice(amount=16_000 + db.query(Invoice).count())
    run_id = start(db, "vendor_payment", inv, ANALYST)
    db.expire_all()
    approval_id = db.get(WorkflowRun, run_id).approvals[0].id
    with monkeypatch.context() as m:
        m.setattr(engine, "drive", lambda *a, **k: False)  # died right after the commit
        engine.decide(db, approval_id, APPROVER, "approved", None)
    assert _run(run_id).status == "running" and _payments(inv) == 0
    _lapse(run_id)
    engine.recover()
    assert _run(run_id).status == "completed" and _payments(inv) == 1


def test_transient_failure_is_retried_and_a_lasting_one_stops(db, invoice, monkeypatch):
    calls = []
    real = service.sanctions_screen

    def flaky(*a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise OperationalError("SELECT secret", {}, Exception("connection lost"))
        return real(*a, **k)

    monkeypatch.setattr(service, "sanctions_screen", flaky)
    inv = invoice()
    run_id = start(db, "vendor_payment", inv, ANALYST)
    assert _run(run_id).status == "running" and _run(run_id).attempts == 1
    _lapse(run_id)
    engine.recover()
    assert _run(run_id).status == "completed" and _run(run_id).attempts == 0 and _payments(inv) == 1

    def broken(*a, **k):
        raise OperationalError("SELECT secret", {}, Exception("connection lost"))

    monkeypatch.setattr(service, "sanctions_screen", broken)
    inv = invoice(vendor="V-202")
    run_id = start(db, "vendor_payment", inv, ANALYST)
    for _ in range(4):
        _lapse(run_id)
        engine.recover()
    run = _run(run_id)
    assert run.status == "failed" and "secret" not in run.summary and _payments(inv) == 0

    monkeypatch.setattr(service, "sanctions_screen", real)
    with SessionLocal() as s:
        engine.drive(run_id, engine.retry(s, run_id, ANALYST))
    assert _run(run_id).status == "completed" and _payments(inv) == 1
    with SessionLocal() as s, pytest.raises(engine.ApprovalError):
        engine.retry(s, run_id, ANALYST)


def test_a_run_that_keeps_killing_its_worker_is_given_up(db, invoice):
    run = engine.create_run(db, "vendor_payment", invoice(), ANALYST, "t")
    run.attempts, run.lease_until = 3, clock.wall() - timedelta(seconds=1)
    db.commit()
    engine.recover()
    assert _run(run.id).status == "failed"


def test_booking_and_filing_are_idempotent(db):
    app = db.get(LoanApplication, "LA-5007")
    before = app.status
    first, second = service.book_loan(db, app, 0.0899), service.book_loan(db, app, 0.0899)
    assert first["loan_account"] == second["loan_account"]
    assert db.query(Account).filter(Account.id == first["loan_account"]).count() == 1
    a, b = (service.file_sar(db, "run-x", ["C-1009"], "text") for _ in range(2))
    assert a["filing_id"] == b["filing_id"]
    db.rollback()
    assert db.get(LoanApplication, "LA-5007").status == before


def test_redelivered_webhook_is_counted_once(client, tokens, db):
    body = {"account_id": "A-1030-CA", "amount": 61.2, "merchant": "Daily Basket", "category": "groceries",
            "channel": "card_present"}
    headers = tokens["analyst"] | {"Idempotency-Key": "evt-1"}
    a, b = (client.post("/api/transactions", json=body, headers=headers).json() for _ in range(2))
    assert a["transaction_id"] == b["transaction_id"] and a["score"] == b["score"]
    assert db.query(Transaction).filter(Transaction.idempotency_key == "evt-1").count() == 1
    assert client.post("/api/transactions", json=body | {"amount": 999}, headers=headers).status_code == 422


@pytest.mark.parametrize("a,b,same", [("HPM-1182", "hpm 1182", True), ("INV-0042", "INV42", True),
                                      ("QDS-4471", "QDS-4480", False), ("A-100", "A-1", False)])
def test_invoice_numbers_are_compared_as_the_policy_says(a, b, same):
    assert (service.normalize_invoice_number(a) == service.normalize_invoice_number(b)) is same


def test_respelled_invoice_number_is_a_duplicate(db, invoice):
    invoice(amount=700.0, number="BOS-00771")
    second = invoice(amount=905.0, number="BOS 771")
    run_id = start(db, "vendor_payment", second, ANALYST)
    assert _run(run_id).status == "rejected" and _payments(second) == 0


def test_concurrent_audit_writers_keep_one_chain(client):
    def write(n):
        with SessionLocal() as s:
            for i in range(10):
                audit.record(s, actor=f"t{n}", role="system", action="test.parallel", resource_type="t")

    threads = [threading.Thread(target=write, args=(n,)) for n in range(5)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    with SessionLocal() as s:
        assert audit.verify_chain(s)["valid"]


def test_readiness_follows_the_database(client, monkeypatch):
    assert client.get("/api/ready").status_code == 200
    monkeypatch.setattr(engine, "checkpointer", lambda: (_ for _ in ()).throw(ConnectionError("down")))
    assert client.get("/api/ready").status_code == 503
    assert client.get("/api/health").status_code == 200


def test_older_databases_are_upgraded_in_place(tmp_path):
    from app.db import Base, _upgrade

    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript("""
        CREATE TABLE workflow_runs (id VARCHAR(12) PRIMARY KEY, workflow VARCHAR(40), subject_id VARCHAR(40),
            title VARCHAR(300), status VARCHAR(30), risk_level VARCHAR(10), summary TEXT, result JSON,
            provider VARCHAR(20), created_by VARCHAR(200), created_at DATETIME, updated_at DATETIME);
        INSERT INTO workflow_runs (id, workflow, subject_id, created_at) VALUES
            ('a', 'loan_review', 'LA-1', '2026-01-01'), ('b', 'loan_review', 'LA-1', '2026-01-02'),
            ('c', 'vendor_payment', 'INV-1', '2026-01-01');
    """)
    old.commit()
    old.close()
    eng = create_engine(f"sqlite:///{path}")
    for _ in range(2):  # running it again changes nothing
        with eng.begin() as conn:
            _upgrade(conn)
            Base.metadata.create_all(conn)
    with eng.connect() as conn:
        keys = dict(conn.execute(text("SELECT id, case_key FROM workflow_runs")).all())
    assert keys == {"a": None, "b": "loan_review:LA-1", "c": "vendor_payment:INV-1"}
    assert any(i["unique"] and i["column_names"] == ["case_key"] for i in inspect(eng).get_indexes("workflow_runs"))


def test_recovery_loop_picks_up_abandoned_runs(db, invoice, monkeypatch):
    import time

    monkeypatch.setattr(engine.get_settings(), "recovery_interval_seconds", 0.05)
    inv = invoice()
    run = engine.create_run(db, "vendor_payment", inv, ANALYST, "t")  # the process died before driving it
    _lapse(run.id)
    loop = engine.RecoveryLoop()
    loop.start()
    try:
        deadline = time.time() + 10
        while _run(run.id).status == "running" and time.time() < deadline:
            time.sleep(0.05)
    finally:
        loop.stop()
    assert _run(run.id).status == "completed" and _payments(inv) == 1
