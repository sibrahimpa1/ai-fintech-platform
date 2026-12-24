import math

from app import clock
from app.fraud.model import load, metrics
from app.models import FraudAlert, LoanApplication, WorkflowRun


def test_model_beats_rules_baseline():
    m = metrics()
    assert m["model"]["pr_auc"] > m["rules_baseline"]["pr_auc"] + 0.2
    assert m["model"]["at_alert_threshold"]["precision"] > 0.6


def test_explanations_add_up_to_score(db):
    alert = db.query(FraudAlert).filter(FraudAlert.id != "AML-STRUCT1").first()
    from app.bank.service import score_transaction

    result = score_transaction(db, alert.transaction)
    model = load()
    from app.fraud.features import vector

    exp = model.explain(vector(result["features"]), top=50)
    total = exp["base_log_odds"] + sum(c["contribution"] for c in exp["contributions"])
    assert math.isclose(total, exp["log_odds"], abs_tol=0.02)
    assert math.isclose(1 / (1 + math.exp(-exp["log_odds"])), exp["score"], abs_tol=1e-3)


def test_realtime_scoring_raises_alert(client, tokens):
    risky = {"account_id": "A-1020-CA", "amount": 2400, "merchant": "CardVault Digital", "category": "gift_cards",
             "channel": "online", "country": "RO", "new_device": True, "ts": "2026-11-05T03:12:00Z"}
    r = client.post("/api/transactions", json=risky, headers=tokens["analyst"]).json()
    assert r["score"] >= 0.5 and r["alert_id"]
    assert r["contributions"][0]["contribution"] > 0
    normal = {"account_id": "A-1020-CA", "amount": 42.5, "merchant": "FreshCart Market", "category": "groceries",
              "channel": "card_present", "country": "US", "new_device": False, "ts": "2026-11-05T12:30:00Z"}
    assert client.post("/api/transactions", json=normal, headers=tokens["analyst"]).json()["score"] < 0.2


def test_customer_360_is_masked_and_audited(client, tokens):
    r = client.get("/api/customers/C-1009", headers=tokens["analyst"]).json()
    assert r["profile"]["ssn_last4"] and "ssn" not in r["profile"]
    events = client.get("/api/audit?action=customer.viewed", headers=tokens["auditor"]).json()["events"]
    assert any(e["resource_id"] == "C-1009" for e in events)


def test_copilot_uses_tools(client, tokens):
    r = client.post("/api/copilot", json={"question": "Why was alert AML-STRUCT1 flagged?"}, headers=tokens["analyst"])
    body = r.json()
    assert [c["name"] for c in body["tool_calls"]] == ["get_fraud_alert"]
    assert "AML-STRUCT1" in body["answer"]
    r = client.post("/api/copilot", json={"question": "What does policy say about vendor bank account changes?"},
                    headers=tokens["analyst"]).json()
    assert r["tool_calls"][0]["name"] == "search_documents" and "callback" in r["answer"].lower()


def test_cash_flow_and_accounts(client, tokens):
    data = client.get("/api/metrics/overview", headers=tokens["analyst"]).json()
    flow = data["cash_flow"]
    assert len(flow) == 61 and [d["date"] for d in flow] == sorted(d["date"] for d in flow)
    assert all(d["money_out"] > 0 for d in flow[:-1]) and sum(d["money_in"] for d in flow) > 0
    assert round(sum(d["payments"] for d in flow), 2) == data["kpis"]["payments_released"]
    assert round(sum(d["loans"] for d in flow), 2) == data["kpis"]["loans_booked"]
    assert {a["kind"] for a in data["accounts"]} >= {"checking", "savings", "card"}


def test_metrics_overview(client, tokens):
    k = client.get("/api/metrics/overview", headers=tokens["analyst"]).json()["kpis"]
    assert k["runs_30d"] > 50 and 0 < k["automation_rate"] < 1


def test_seeded_customers_live_within_their_income(client, tokens):
    """Ordinary spending fits the income. Overspending by a little is allowed for a few."""
    from sqlalchemy import func, select

    from app.db import SessionLocal
    from app.models import Customer, LoanApplication, Transaction

    with SessionLocal() as db:
        spend = dict(db.execute(select(Transaction.customer_id, func.sum(Transaction.amount) / 3).where(
            Transaction.direction == "debit", Transaction.is_fraud.is_(False), Transaction.id.like("T26%"),
        ).group_by(Transaction.customer_id)).all())
        left = {c.id: (c.annual_income / 12 - c.monthly_debt - spend.get(c.id, 0)) / (c.annual_income / 12)
                for c in db.execute(select(Customer)).scalars()}
        applicants = set(db.execute(select(LoanApplication.customer_id)).scalars())
    assert sum(v < 0 for v in left.values()) <= len(left) * 0.03
    assert min(left.values()) > -0.15
    assert min(left[c] for c in applicants) > 0
    # The fraud patterns are still far outside ordinary spending.
    assert client.get("/api/networks", headers=tokens["analyst"]).json()["networks"][0]["score"] == 100


def test_runs_that_started_in_the_same_moment_go_by_the_loan(client, db, tokens):
    now = clock.now()
    loans = [LoanApplication(id=f"LA-97{n}", customer_id="C-1009", amount=5_000, term_months=24, purpose="Repairs",
                             status="withdrawn", submitted_at="2026-11-05") for n in range(4)]
    # the run ids are against the order of the loans, as random ones can be
    runs = [WorkflowRun(id=f"{9 - n}" * 12, workflow="loan_review", subject_id=loan.id, title=loan.id, status="completed", created_by="x@y",
                        created_at=now, updated_at=now) for n, loan in enumerate(loans)]
    db.add_all(loans + runs)
    db.commit()
    try:
        shown = client.get("/api/customers/C-1009", headers=tokens["analyst"]).json()["workflows"]
        assert [w["subject_id"] for w in shown if w["subject_id"].startswith("LA-97")] == ["LA-973", "LA-972", "LA-971", "LA-970"]
    finally:
        for row in runs + loans:
            db.delete(row)
        db.commit()
