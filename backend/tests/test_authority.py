"""The approval matrix: limits, two signatures, delegation, expiry and conditions."""

from datetime import timedelta
from types import SimpleNamespace

import pytest

from app import authority, clock
from app.db import SessionLocal
from app.models import Approval, AuthorityGrant, Invoice, Payment, PurchaseOrder, SanctionsEntry, Vendor, WorkflowRun
from app.security.auth import Principal
from app.workflows import conditions, engine
from app.workflows.history import start

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
THEO = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")
NADIA = Principal("nadia.controller@ledgerline.example", "Nadia Brandt", "approver")
INES = Principal("ines.admin@ledgerline.example", "Ines Marchetti", "admin")


@pytest.fixture
def pay(db):
    """Start a payment run for a new vendor and invoice, and return its approval id."""
    def make(amount, starter=ANALYST, **vendor):
        n = db.query(Invoice).count() + 100
        v = Vendor(id=f"V-A{n}", name=f"Zephyr Test Vendor {n}", country="US", phone="(415) 555-0100",
                   bank_account_last4="1111", callback_verified=vendor.pop("callback_verified", True), **vendor)
        today = clock.now().date().isoformat()
        db.add(v)
        db.flush()
        db.add(PurchaseOrder(id=f"PO-A{n}", vendor_id=v.id, amount=amount, description="t"))
        db.add(Invoice(id=f"INV-A{n}", vendor_id=v.id, po_id=f"PO-A{n}", invoice_number=f"AUT-{n}", amount=amount,
                       invoice_date=today, due_date=today,
                       raw_text=f"INVOICE\nFrom: {v.name}\nInvoice No: AUT-{n}\nDate: {today}\nPO Reference: PO-A{n}\n"
                                f"Amount Due: ${amount:,.2f}\nTerms: Net 30\n"))
        db.commit()
        run_id = start(db, "vendor_payment", f"INV-A{n}", starter)
        db.expire_all()
        run = db.get(WorkflowRun, run_id)
        return SimpleNamespace(run=run_id, id=run.approvals[0].id, vendor=v.id, invoice=f"INV-A{n}")
    return make


@pytest.fixture
def grants(db):
    """Remove every grant a test adds."""
    before = {g.id: (g.limit, g.revoked_at) for g in db.query(AuthorityGrant)}
    yield
    db.rollback()
    for g in db.query(AuthorityGrant).order_by(AuthorityGrant.parent_id.is_(None)):
        if g.id not in before:
            db.delete(g)
            db.flush()
        else:
            g.limit, g.revoked_at = before[g.id]
    db.commit()


def _status(approval_id):
    with SessionLocal() as s:
        a = s.get(Approval, approval_id)
        return a.status, len(a.signatures), a.run.status


def _refused(db, case, user, status=403, decision="approved", **kw):
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, case.id, user, decision, None, **kw)
    assert e.value.status == status
    return str(e.value)


def _paid(case):
    with SessionLocal() as s:
        return s.query(Payment).filter(Payment.invoice_id == case.invoice).count()


def _grant(db, user, name):
    return db.query(AuthorityGrant).filter_by(user_email=user.email, authority=name, parent_id=None).one().id


@pytest.mark.parametrize("amount,sanctions,network,expected", [
    (9_000, False, False, ["payments_approver"]),
    (100_000, False, False, ["payments_approver"]),
    (100_000.01, False, False, ["payments_approver", "controller"]),
    (500_000.01, False, False, ["payments_approver", "cfo"]),
    (4_300, True, False, ["compliance"]),
    (40_000, True, False, ["compliance", "payments_approver"]),
    (8_950, False, True, ["compliance", "payments_approver"]),
])
def test_matrix_follows_the_policy(amount, sanctions, network, expected):
    assert [s["authority"] for s in authority.payment_stages(amount, sanctions, network)] == expected


def test_large_payment_needs_two_people(db, pay):
    case = pay(140_000.0)
    assert "Controller" not in _refused(db, case, INES)
    engine.decide(db, case.id, THEO, "approved", None)
    assert _status(case.id) == ("pending", 1, "awaiting_approval") and _paid(case) == 0
    assert "already signed" in _refused(db, case, THEO)
    engine.decide(db, case.id, NADIA, "approved", None)
    assert _status(case.id) == ("approved", 2, "completed") and _paid(case) == 1


def test_second_signer_can_still_reject(db, pay):
    case = pay(141_000.0)
    engine.decide(db, case.id, THEO, "approved", None)
    engine.decide(db, case.id, NADIA, "rejected", "Budget is spent")
    assert _status(case.id)[0] == "rejected" and _paid(case) == 0


def test_amount_above_a_personal_limit_is_refused(db, pay):
    assert "limit of $250,000" in _refused(db, pay(260_000.0), THEO)


def test_nobody_signs_twice_through_a_delegation(db, pay, grants):
    grant = authority.delegate(db, NADIA, _grant(db, NADIA, "controller"), THEO.email, 5, 200_000, "Leave")
    db.commit()
    case = pay(142_000.0)
    engine.decide(db, case.id, THEO, "approved", None)
    assert "already signed" in _refused(db, case, THEO)
    authority.revoke(db, NADIA, grant.id)


def test_delegate_acts_within_the_delegated_limit_and_time(db, pay, grants):
    grant = authority.delegate(db, NADIA, _grant(db, NADIA, "controller"), INES.email, 5, 150_000, "Leave")
    db.commit()
    small, large = pay(143_000.0), pay(160_000.0)
    engine.decide(db, small.id, THEO, "approved", None)
    engine.decide(db, large.id, THEO, "approved", None)
    assert "limit of $150,000" in _refused(db, large, INES)
    signed = engine.decide(db, small.id, INES, "approved", None)
    assert signed.signatures[1].acting_for == NADIA.email and _paid(small) == 1
    grant = db.get(AuthorityGrant, grant.id)
    grant.expires_at = clock.now() - timedelta(minutes=1)
    db.commit()
    assert "Needs the Controller" in _refused(db, large, INES)


def test_starter_cannot_approve_through_a_stand_in(db, pay, grants):
    """Theo starts the payment; Ines holds only what Theo lent her."""
    authority.delegate(db, THEO, _grant(db, THEO, "payments_approver"), INES.email, 5, 50_000, "Leave")
    db.commit()
    case = pay(20_500.0, starter=THEO)
    assert "acting for theo" in _refused(db, case, INES)


def test_delegation_rules(db, grants):
    mine = _grant(db, THEO, "payments_approver")
    for args, message in [((THEO, mine, INES.email, 11, 1_000.0, "x"), "at most 10"),
                          ((THEO, mine, INES.email, 5, 900_000.0, "x"), "above your own"),
                          ((THEO, mine, INES.email, 5, None, "x"), "above your own"),
                          ((THEO, mine, THEO.email, 5, 1_000.0, "x"), "someone else"),
                          ((THEO, mine, ANALYST.email, 5, 1_000.0, "x"), "cannot sign"),
                          ((INES, mine, NADIA.email, 5, 1_000.0, "x"), "do not hold")]:
        with pytest.raises(authority.GrantError, match=message):
            authority.delegate(db, *args)
    lent = authority.delegate(db, THEO, mine, INES.email, 5, 1_000.0, "x")
    with pytest.raises(authority.GrantError, match="passed on"):
        authority.delegate(db, INES, lent.id, NADIA.email, 5, 500.0, "x")
    # Ending the authority behind it ends the delegation.
    probe = SimpleNamespace(stages=[{"authority": "payments_approver"}], signatures=[], conditions=[], draft=None,
                            amount=900.0, requested_by="x", run=SimpleNamespace(created_by="x"), required_role="approver")
    db.flush()
    assert authority.Signer(db, INES).check(probe).acting_for == THEO.email
    db.get(AuthorityGrant, mine).revoked_at = clock.now()
    db.flush()
    assert not authority.Signer(db, INES).check(probe).ok


def test_admin_cannot_raise_their_own_limit(client, tokens, grants):
    body = {"user_email": INES.email, "authority": "cfo", "limit": None}
    r = client.put("/api/authority/grants", json=body, headers=tokens["admin"])
    assert r.status_code == 422 and "Another admin" in r.json()["detail"]
    assert client.put("/api/authority/grants", json=body, headers=tokens["approver"]).status_code == 403
    r = client.put("/api/authority/grants", json=body | {"user_email": NADIA.email}, headers=tokens["admin"])
    assert r.status_code == 200


def test_changed_records_void_the_approval(db, pay):
    case = pay(21_500.0)
    db.get(Vendor, case.vendor).bank_account_last4 = "9999"
    db.commit()
    assert "records changed" in _refused(db, case, THEO, 409)
    assert _status(case.id) == ("void", 0, "expired") and _paid(case) == 0
    again = start(db, "vendor_payment", case.invoice, ANALYST)  # the case is free again
    assert again != case.run


def test_overdue_approval_lapses_and_the_case_can_be_restarted(db, pay):
    case = pay(22_500.0)
    db.get(Approval, case.id).expires_at = clock.now() - timedelta(seconds=1)
    db.commit()
    assert "expired" in _refused(db, case, THEO, 409)
    other = pay(23_500.0)
    db.get(Approval, other.id).expires_at = clock.now() - timedelta(seconds=1)
    db.commit()
    assert engine.expire_overdue() == 1 and _status(other.id)[0] == "expired"
    assert start(db, "vendor_payment", other.invoice, ANALYST)


def test_changed_bank_account_needs_a_callback_by_someone_else(db, pay):
    case = pay(900.0, callback_verified=False, bank_account_changed_at=clock.now().date().isoformat())
    assert "callback" in _refused(db, case, THEO, 422)
    conditions.record_callback(db, case.id, ANALYST, "Pat Doe, Finance", False)
    assert "did not confirm" in _refused(db, case, THEO, 422)
    conditions.record_callback(db, case.id, THEO, "Pat Doe, Finance", True)
    assert "recorded the callback" in _refused(db, case, THEO)
    engine.decide(db, case.id, NADIA, "approved", None)
    assert _paid(case) == 1


def test_dti_exception_needs_a_factor_the_records_support(db):
    approval = db.query(WorkflowRun).filter_by(subject_id="LA-5003").one().approvals[0]
    case = SimpleNamespace(id=approval.id)
    assert "compensating factor" in _refused(db, case, THEO, 422)
    options = {o["key"]: o["ok"] for o in approval.conditions[0]["options"]}
    assert options["score"] is False  # 712 is below 720
    with pytest.raises(engine.ApprovalError):
        conditions.set_factor(db, approval.id, THEO, "score")
    good = next(k for k, ok in options.items() if ok)
    a = conditions.set_factor(db, approval.id, THEO, good)
    assert a.conditions[0]["value"] == good and a.conditions[0]["done"]


def test_payee_is_screened_again_at_release(db, pay):
    case = pay(24_500.0)
    entry = SanctionsEntry(name=db.get(Vendor, case.vendor).name, country="US", program="TEST")
    db.add(entry)
    db.commit()
    try:
        engine.decide(db, case.id, THEO, "approved", None)
        with SessionLocal() as s:
            run = s.get(WorkflowRun, case.run)
            assert run.result["outcome"] == "stopped" and "sanctions" in run.summary and run.case_key is None
        assert _paid(case) == 0
    finally:
        db.delete(entry)
        db.commit()


def test_api_tells_each_person_whether_they_can_sign(client, tokens, db, pay):
    case = pay(144_000.0)
    engine.decide(db, case.id, THEO, "approved", None)

    def view(who):
        return client.get(f"/api/workflows/{case.run}", headers=tokens[who]).json()["approvals"][0]

    assert view("controller")["can_sign"] and not view("approver")["can_sign"]
    assert "analyst" not in view("analyst")["why_not"] and not view("auditor")["can_sign"]
    assert view("controller")["stages"][0]["signature"]["signer"] == THEO.email
    mine = client.get("/api/cases?view=mine", headers=tokens["controller"]).json()["rows"]
    assert case.invoice in {r["subject_id"] for r in mine}
    assert case.invoice not in {r["subject_id"] for r in
                                client.get("/api/cases?view=mine", headers=tokens["approver"]).json()["rows"]}
