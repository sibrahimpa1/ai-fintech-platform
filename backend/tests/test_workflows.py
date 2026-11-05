import pytest

from app.models import Approval, Payment, WorkflowRun
from app.security.auth import Principal
from app.workflows import engine
from app.workflows.history import start

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
APPROVER = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")
ADMIN = Principal("ines.admin@ledgerline.example", "Ines Marchetti", "admin")


def _run(db, workflow, subject):
    run_id = start(db, workflow, subject, ANALYST)
    db.expire_all()
    return db.get(WorkflowRun, run_id)


def test_clean_invoice_goes_straight_through(db):
    run = _run(db, "vendor_payment", "INV-3001")
    assert run.status == "completed" and run.result["outcome"] == "paid"
    assert not run.approvals
    assert [s.node for s in run.steps][:3] == ["load_invoice", "extract_fields", "three_way_match"]
    assert db.query(Payment).filter(Payment.invoice_id == "INV-3001").count() == 1


def test_duplicate_invoice_is_rejected_without_payment(db):
    run = _run(db, "vendor_payment", "INV-3007")
    assert run.status == "rejected" and run.result["outcome"] == "rejected"
    assert db.query(Payment).filter(Payment.invoice_id == "INV-3007").count() == 0


def test_amount_mismatch_needs_approval_and_resumes(db):
    run = _run(db, "vendor_payment", "INV-3004")
    assert run.status == "awaiting_approval"
    approval = run.approvals[0]
    assert any("3-way match" in r for r in approval.reasons)
    # Segregation of duties: the analyst who started it cannot approve it.
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, approval.id, ANALYST, "approved", None)
    assert e.value.status == 403
    engine.decide(db, approval.id, APPROVER, "approved", "Variance confirmed with vendor")
    db.expire_all()
    run = db.get(WorkflowRun, run.id)
    assert run.status == "completed" and run.result["outcome"] == "paid"
    assert run.steps[-1].node == "execute"


def test_sanctions_hit_requires_admin(db):
    run = db.query(WorkflowRun).filter(WorkflowRun.subject_id == "INV-3005").one()  # seeded pending
    approval = run.approvals[0]
    assert approval.required_role == "admin"
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, approval.id, APPROVER, "approved", None)
    assert e.value.status == 403


def test_reject_requires_comment(db):
    run = db.query(WorkflowRun).filter(WorkflowRun.subject_id == "INV-3002").one()
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, run.approvals[0].id, APPROVER, "rejected", "  ")
    assert e.value.status == 422


def test_low_score_loan_routes_to_decline_review(db):
    run = _run(db, "loan_review", "LA-5004")
    assert run.status == "awaiting_approval"
    approval = run.approvals[0]
    assert "Decline" in approval.action
    assert any("Credit score" in r for r in approval.reasons)
    memo = next(s for s in run.steps if s.node == "credit_memo").data
    assert memo["recommendation"] == "decline"


def test_large_loan_needs_senior_approval(db):
    run = db.query(WorkflowRun).filter(WorkflowRun.subject_id == "LA-5002").one()
    assert run.status == "awaiting_approval"
    assert any("Senior Credit Officer" in r for r in run.approvals[0].reasons)


def test_policy_citations_attached(db):
    run = db.query(WorkflowRun).filter(WorkflowRun.subject_id == "LA-5002").one()
    cites = next(s for s in run.steps if s.kind == "rag").data["citations"]
    assert cites and all(c["document_id"] == "credit-policy" for c in cites)


def test_structuring_alert_drafts_sar(db):
    run = db.query(WorkflowRun).filter(WorkflowRun.subject_id == "AML-STRUCT1").one()
    assert run.status == "awaiting_approval"
    narrative = next(s for s in run.steps if s.node == "draft_narrative").data
    assert narrative["recommendation"] == "file_sar" and "structuring" in narrative["narrative"]


def test_start_api_runs_in_background(client, tokens):
    subjects = client.get("/api/workflows/subjects", headers=tokens["analyst"]).json()
    case = subjects["loan_review"][0]["id"]
    r = client.post("/api/workflows", json={"workflow": "loan_review", "subject_id": case}, headers=tokens["analyst"])
    assert r.status_code == 202
    run = client.get(f"/api/workflows/{r.json()['id']}", headers=tokens["analyst"]).json()
    assert run["status"] in ("completed", "awaiting_approval") and len(run["steps"]) >= 6
    dup = client.post("/api/workflows", json={"workflow": "loan_review", "subject_id": case}, headers=tokens["analyst"])
    assert dup.status_code == 409


def test_approval_api(client, tokens, db):
    pending = client.get("/api/approvals", headers=tokens["approver"]).json()
    target = next(a for a in pending if a["required_role"] == "approver")
    r = client.post(f"/api/approvals/{target['id']}/decision", json={"decision": "approved"}, headers=tokens["approver"])
    assert r.status_code == 200 and r.json()["status"] == "approved"
    again = client.post(f"/api/approvals/{target['id']}/decision", json={"decision": "approved"},
                        headers=tokens["approver"])
    assert again.status_code == 409
    assert db.get(Approval, target["id"]).decided_by == "theo.approver@ledgerline.example"
