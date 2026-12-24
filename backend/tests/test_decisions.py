"""Evidence checks, the loan simulator, the fraud policy and the case queue."""

import numpy as np
import pytest

from app import lending
from app.evidence import Evidence, check
from app.fraud import policy
from app.models import FraudPolicy, LoanApplication, WorkflowRun
from app.security.auth import Principal
from app.workflows.history import start

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")

EV = Evidence()
EV.add("Deposit", "TS00700001: $9,450.20 on 2026-10-24", "Core banking")
EV.add("Total", "5 in 30 days, $47,120.90 in total", "Rule")


@pytest.mark.parametrize("text,cites,ok", [
    ("A deposit of $9,450.20 was made on October 24, 2026.", ["E1"], True),
    ("A deposit of $9,450 was made on 2026-10-24.", ["E1"], True),
    ("A deposit of $9,500 was made.", ["E1"], False),
    ("A deposit was made on 2026-10-25.", ["E1"], False),
    ("Five deposits totalled $47,120.90.", ["E2"], True),
    ("Six deposits totalled $47,120.90.", ["E2"], False),
    ("Five deposits totalled $47,120.90.", ["E1"], False),
    ("Transaction TS00700002 is suspicious.", ["E1"], False),
    ("The pattern is suspicious.", [], False),
    ("The pattern is suspicious.", ["E9"], False),
])
def test_claims_are_checked_against_what_they_cite(text, cites, ok):
    assert (not check([{"text": text, "evidence": cites}], EV.items)[0]["issues"]) is ok


def test_seeded_sar_draft_is_fully_supported(db):
    draft = db.query(WorkflowRun).filter_by(subject_id="AML-STRUCT1").one().approvals[0].draft
    assert draft["unsupported"] == 0 and all(c["evidence"] for c in draft["claims"])


def test_model_drafts_are_checked_and_corrected_once(monkeypatch):
    from types import SimpleNamespace

    from app.workflows import narratives

    answers = [{"claims": [{"text": "They moved $1,000,000.", "evidence": ["E1"]}], "recommendation": "file_sar"},
               {"claims": [{"text": "They deposited $9,450.20.", "evidence": ["E1"]}], "recommendation": "file_sar"}]
    prompts = []

    class Fake:
        mode = "anthropic"

        def run(self, prompt, **_):
            prompts.append(prompt)
            return answers[len(prompts) - 1]

    monkeypatch.setattr(narratives, "llm", Fake)
    out = narratives.write_claims({"actor": "a", "actor_role": "r", "run_id": "x"}, SimpleNamespace(db=None), "t", EV,
                                  [], None)
    assert out["unsupported"] == 0 and "rejected_claims" in prompts[1]


BASE = {"score": 712, "income": 6_000.0, "debt": 1_500.0, "nsf": 0, "employment": 30, "spend": 1_200.0}


def test_best_offer_passes_and_the_next_step_does_not():
    offer = lending.best_offer(BASE, 60_000)
    facts = {k: v for k, v in BASE.items() if k != "spend"}
    ok = lending.assess(amount=offer["amount"], term=offer["term_months"], **facts)
    assert ok["dti"] <= lending.STANDARD_DTI
    for term in lending.TERMS:
        over = lending.assess(amount=offer["amount"] + 500, term=term, **facts)
        assert not all(c["passed"] for c in over["checks"] if c["key"] != "auto_limit")
    assert lending.best_offer(BASE | {"score": 620}, 10_000) is None


def test_stress_grid_gets_worse_with_each_shock_and_finds_the_limit():
    s = lending.stress(BASE, 15_000, 48)
    dti = np.array([[c["dti"] for c in row] for row in s["grid"]])
    assert (np.diff(dti, axis=0) > 0).all() and (np.diff(dti, axis=1) > 0).all()
    facts = {k: v for k, v in BASE.items() if k != "spend"}
    at_limit = lending.assess(amount=15_000, term=48, **facts | {"income": 6_000 * (1 - s["income_drop_to_limit"])})
    assert at_limit["dti"] == pytest.approx(lending.MAX_DTI, abs=0.001)


def test_tier_c_above_25k_is_not_approved_automatically():
    facts = {k: v for k, v in BASE.items() if k != "spend"} | {"income": 20_000.0}

    def failed(score, amount):
        return [c["key"] for c in lending.assess(amount=amount, term=60, **facts | {"score": score})["checks"]
                if not c["passed"]]

    assert failed(660, 30_000) == ["auto_tier"] and failed(720, 30_000) == [] and failed(660, 25_000) == []


def test_decline_notice_uses_approved_codes_only(db):
    customer = db.get(LoanApplication, "LA-5004").customer_id
    db.add(LoanApplication(id="LA-DECL", customer_id=customer, amount=8_000, term_months=24, purpose="Moving",
                           submitted_at="2026-11-04"))
    db.commit()
    run = db.get(WorkflowRun, start(db, "loan_review", "LA-DECL", ANALYST))
    draft = run.approvals[0].draft
    codes = {code for code, _ in lending.REASON_CODES.values()}
    assert 1 <= len(draft["claims"]) <= 4 and {c["code"] for c in draft["claims"]} <= codes
    assert not draft["editable"] and draft["unsupported"] == 0


def test_loan_simulation_changes_nothing(client, tokens, db):
    r = client.post("/api/loans/LA-5002/simulate", json={"amount": 30_000, "term_months": 36}, headers=tokens["auditor"])
    assert r.status_code == 200 and r.json()["amount"] == 30_000
    assert db.get(LoanApplication, "LA-5002").amount == 62_000


# ---------------------------------------------------------------- fraud policy

def _h(rows):
    h = policy.History.__new__(policy.History)
    s, a, f, d, c = zip(*rows)
    h.score, h.amount, h.fraud, h.day, h.customer = map(np.array, (s, a, f, d, c))
    return h


ASSUME = {"review_cost": 10.0, "false_block_cost": 50.0, "reviews_per_day": 1, "review_catch_rate": 1.0}


def test_replay_adds_up_and_respects_capacity():
    h = _h([(0.9, 1000.0, True, 0, 0), (0.9, 40.0, False, 0, 1), (0.6, 500.0, True, 0, 2), (0.5, 300.0, True, 0, 3),
            (0.5, 300.0, True, 1, 3), (0.1, 80.0, True, 1, 4), (0.55, 20.0, False, 1, 5)])
    r = policy._replay(h, np.ones(7, bool), 0.4, 0.8, 0.0, ASSUME)
    # Day 0: one review, spent on the 0.6 score; the 0.5 fraud is not reached. Day 1: the 0.55 score is reviewed.
    assert r["reviewed"].tolist() == [False, False, True, False, False, False, True]
    assert r["cost"].tolist() == [0.0, 50.0, 10.0, 300.0, 300.0, 80.0, 10.0]
    s = policy._summary(r)
    assert (s["not_reached"], s["false_blocks"], s["fraud_stopped"]) == (2, 1, 1500.0)


def test_simulation_is_scored_on_days_the_search_did_not_see(client, tokens):
    body = {"review_threshold": 0.3, "block_threshold": 0.8}
    r = client.post("/api/fraud/policy/simulate", json=body, headers=tokens["analyst"]).json()
    assert r["candidate"]["days"] == 30 and r["candidate"]["fraud_total"] > 0
    assert r["saving"]["low"] <= r["saving"]["value"] <= r["saving"]["high"]
    same = {k: r["current"][k] for k in ("review_threshold", "block_threshold", "min_review_amount")}
    r2 = client.post("/api/fraud/policy/simulate", json=same, headers=tokens["analyst"]).json()
    assert r2["saving"] == {"value": 0.0, "low": 0.0, "high": 0.0}
    bad = client.post("/api/fraud/policy/simulate", json={"review_threshold": 0.9, "block_threshold": 0.5},
                      headers=tokens["analyst"])
    assert bad.status_code == 422


def test_policy_change_needs_a_second_person_and_then_drives_scoring(client, tokens, db):
    before = client.get("/api/fraud/policy", headers=tokens["analyst"]).json()["active"]
    txn = {"account_id": "A-1100-CA", "amount": 640.0, "merchant": "VoltBox Electronics", "category": "electronics",
           "channel": "online", "new_device": True, "country": "RO", "ts": "2026-11-05T02:00:00Z"}
    body = {"review_threshold": 0.0101, "block_threshold": 0.0102, "note": "Test: block nearly everything"}
    p = client.post("/api/fraud/policy", json=body, headers=tokens["controller"])
    assert p.status_code == 201
    version = p.json()["version"]
    assert client.post("/api/fraud/policy", json=body, headers=tokens["analyst"]).status_code == 409  # one at a time
    own = client.post(f"/api/fraud/policy/{version}/decision", json={"approve": True}, headers=tokens["controller"])
    assert own.status_code == 403
    no_grant = client.post(f"/api/fraud/policy/{version}/decision", json={"approve": True}, headers=tokens["approver"])
    assert no_grant.status_code == 403
    ok = client.post(f"/api/fraud/policy/{version}/decision", json={"approve": True}, headers=tokens["admin"])
    assert ok.status_code == 200
    try:
        scored = client.post("/api/transactions", json=txn, headers=tokens["analyst"]).json()
        assert scored["decision"] == "block" and scored["policy_version"] == version and scored["alert_id"]
        db.expire_all()
        assert db.query(FraudPolicy).filter_by(status="active").count() == 1
    finally:  # roll back by proposing the earlier thresholds again
        back = {k: before[k] for k in ("review_threshold", "block_threshold", "min_review_amount")} | {"note": "Restore"}
        v = client.post("/api/fraud/policy", json=back, headers=tokens["controller"]).json()["version"]
        assert client.post(f"/api/fraud/policy/{v}/decision", json={"approve": True},
                           headers=tokens["admin"]).status_code == 200
    small = client.post("/api/transactions", json=txn | {"amount": 12.0, "merchant": "Daily Basket", "country": "US",
                                                         "category": "groceries", "new_device": False,
                                                         "ts": "2026-11-05T15:00:00Z"}, headers=tokens["analyst"]).json()
    assert small["decision"] == "allow" and small["alert_id"] is None


def test_only_the_proposer_withdraws(client, tokens):
    body = {"review_threshold": 0.2, "block_threshold": 0.7, "note": "Trial"}
    v = client.post("/api/fraud/policy", json=body, headers=tokens["analyst"]).json()["version"]
    assert client.delete(f"/api/fraud/policy/{v}", headers=tokens["admin"]).status_code == 409
    assert client.delete(f"/api/fraud/policy/{v}", headers=tokens["analyst"]).json()["status"] == "rejected"


# ---------------------------------------------------------------- queue

def test_queue_lists_new_and_started_cases_once(client, tokens):
    data = client.get("/api/cases?limit=500", headers=tokens["analyst"]).json()
    keys = [(r["kind"], r["subject_id"]) for r in data["rows"]]
    assert len(keys) == len(set(keys)) == data["counts"]["open"]
    assert {r["status"] for r in data["rows"]} >= {"new", "awaiting_approval"}
    found = client.get("/api/cases?q=net-", headers=tokens["analyst"]).json()["rows"]
    assert found and all(r["kind"] == "network_case" for r in found)


def test_bulk_start_skips_what_is_taken(client, tokens):
    rows = client.get("/api/cases?kind=aml_triage&limit=500", headers=tokens["analyst"]).json()["rows"]
    new = [r["subject_id"] for r in rows if r["status"] == "new"][-2:]
    items = [{"workflow": "aml_triage", "subject_id": s} for s in [*new, new[0], "NOPE-1"]]
    r = client.post("/api/workflows/bulk", json={"items": items}, headers=tokens["analyst"]).json()
    assert len(r["started"]) == 2 and r["skipped"] == [new[0], "NOPE-1"]
    assert client.post("/api/workflows/bulk", json={"items": items}, headers=tokens["auditor"]).status_code == 403


def test_case_facts(client, tokens):
    for kind, subject in [("loan_review", "LA-5002"), ("vendor_payment", "INV-3003"), ("aml_triage", "AML-STRUCT1")]:
        r = client.get(f"/api/cases/{kind}/{subject}", headers=tokens["auditor"]).json()
        assert r["facts"] and r["run_id"]
    assert client.get("/api/cases/loan_review/LA-0000", headers=tokens["auditor"]).status_code == 404


def test_customer_search_and_profile(client, tokens):
    rows = client.get("/api/customers?q=c-1201", headers=tokens["analyst"]).json()
    assert [r["id"] for r in rows] == ["C-1201"]
    assert client.get("/api/customers?q=%25", headers=tokens["analyst"]).json() == []  # a wildcard is just a character
    profile = client.get("/api/customers/C-1201", headers=tokens["analyst"]).json()
    assert profile["network"]["id"] == "NET-1201"
    assert client.get("/api/customers").status_code == 401
