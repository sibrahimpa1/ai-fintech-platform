"""Ring detection on planted networks, and the case that follows from one."""

import json
import os
from pathlib import Path

import pytest

from app import networks
from app.db import SessionLocal
from app.models import Account, AccountHold, Transfer, WorkflowRun
from app.security.auth import Principal
from app.workflows import conditions, engine
from app.workflows.history import start

ANALYST = Principal("maya.analyst@ledgerline.example", "Maya Okafor", "analyst")
THEO = Principal("theo.approver@ledgerline.example", "Theo Lindqvist", "approver")
INES = Principal("ines.admin@ledgerline.example", "Ines Marchetti", "admin")
RING = {f"C-{n}" for n in range(1201, 1207)}


def _by_member(found, customer):
    return next((n for n in found if customer in {m["id"] for m in n["members"]}), None)


def test_layout_fixture_matches_the_seed(client, tokens):
    """The frontend checks label placement on these networks. UPDATE_FIXTURES=1 rewrites the file."""
    found = client.get("/api/networks", headers=tokens["analyst"]).json()["networks"]
    drawn = [{"id": n["id"], "members": [{"id": m["id"], "name": m["name"]} for m in n["members"]],
              "links": [{k: link[k] for k in ("a", "b", "kind", "ref", "label")} for link in n["links"]],
              "transfers": n["transfers"], "vendors": n["vendors"]} for n in found]
    path = Path(__file__).parents[2] / "frontend/tests/networks.json"
    if os.environ.get("UPDATE_FIXTURES"):
        path.write_text(json.dumps(drawn, indent=1) + "\n")
    assert json.loads(path.read_text()) == drawn


def test_planted_ring_scores_highest_and_look_alikes_do_not(db):
    found = networks.detect(db)
    ring = found[0]
    assert {m["id"] for m in ring["members"]} == RING and ring["score"] >= 80
    assert {s["key"] for s in ring["signals"]} >= {"shared_device", "pass_through", "round_trip", "vendor_payee"}
    family = _by_member(found, "C-1231")
    assert family["score"] < networks.REPORT_SCORE
    # The branch tablet links nobody.
    assert all(x["ref"] != "device:D-120" for n in found for x in n["links"])


def test_every_signal_names_records_that_exist(db):
    ring = networks.detect(db)[0]
    ids = {t.id for t in db.query(Transfer)}
    for s in ring["signals"]:
        assert s["evidence"]
        if s["key"] in ("pass_through", "round_trip"):
            assert set(s["evidence"]) <= ids
    assert ring["score"] == min(100, sum(s["points"] for s in ring["signals"]))


def _t(i, a, b, amount, hours):
    from datetime import timedelta

    from app.clock import DEMO_START

    return Transfer(id=str(i), ts=DEMO_START + timedelta(hours=hours), from_customer=a, to_customer=b,
                    from_account=a, to_account=b, amount=amount)


def test_round_trip_needs_time_order_and_similar_amounts():
    assert networks.round_trip([_t(1, "A", "B", 1000, 0), _t(2, "B", "C", 950, 5), _t(3, "C", "A", 900, 9)])
    assert not networks.round_trip([_t(1, "A", "B", 1000, 9), _t(2, "B", "C", 950, 5), _t(3, "C", "A", 900, 0)])
    assert not networks.round_trip([_t(1, "A", "B", 1000, 0), _t(2, "B", "C", 100, 5), _t(3, "C", "A", 90, 9)])
    assert not networks.round_trip([_t(1, "A", "B", 1000, 0), _t(2, "B", "A", 950, 5)])


def test_pass_through_needs_three_senders_and_money_leaving():
    paid_in = [_t(i, s, "X", 1000, i) for i, s in enumerate("ABC")]
    assert networks.pass_through(paid_in + [_t(9, "X", "Y", 2900, 20)])["senders"] == ["A", "B", "C"]
    assert not networks.pass_through(paid_in)
    assert not networks.pass_through(paid_in[:2] + [_t(9, "X", "Y", 1900, 20)])
    assert not networks.pass_through(paid_in + [_t(9, "X", "Y", 2900, 200)])


def test_excluding_a_link_is_reversible_and_audited(client, tokens):
    def flat():
        found = client.get("/api/networks", headers=tokens["analyst"]).json()["networks"]
        return _by_member(found, "C-1244")

    before = flat()
    assert before["score"] >= networks.REPORT_SCORE  # a rent collection looks like a pass-through
    r = client.post("/api/networks/exclusions", json={"ref": "customer:C-1244", "reason": "Collects rent for the flat"},
                    headers=tokens["analyst"])
    assert r.status_code == 201
    dup = client.post("/api/networks/exclusions", json={"ref": "customer:C-1244", "reason": "again"},
                      headers=tokens["analyst"])
    assert dup.status_code in (404, 409)
    assert flat() is None
    assert client.delete(f"/api/networks/exclusions/{r.json()['id']}", headers=tokens["analyst"]).status_code == 200
    assert flat()["score"] == before["score"]
    log = client.get("/api/audit?q=network.link", headers=tokens["auditor"]).json()
    actions = [e["action"] for e in (log["events"] if isinstance(log, dict) else log)]
    assert {"network.link_excluded", "network.link_restored"} <= set(actions)


def test_excluding_needs_a_real_link_and_permission(client, tokens):
    body = {"ref": "device:D-999", "reason": "nothing"}
    assert client.post("/api/networks/exclusions", json=body, headers=tokens["analyst"]).status_code == 404
    assert client.post("/api/networks/exclusions", json=body, headers=tokens["auditor"]).status_code == 403


def test_vendor_paid_into_a_ring_goes_to_compliance_first(db):
    approval = db.query(WorkflowRun).filter_by(subject_id="INV-3003").one().approvals[0]
    assert [s["authority"] for s in approval.stages] == ["compliance", "payments_approver"]
    assert any("NET-1201" in r for r in approval.reasons)


@pytest.fixture
def case(db):
    run = db.query(WorkflowRun).filter_by(workflow="network_case", subject_id="NET-1201").first()
    run_id = run.id if run else start(db, "network_case", "NET-1201", ANALYST)
    db.expire_all()
    return db.get(WorkflowRun, run_id)


def test_network_case_ends_in_one_joint_filing_and_holds(db, case):
    draft = case.approvals[0].draft
    assert draft["unsupported"] == 0 and len(draft["claims"]) >= 4
    # An invented amount blocks the filing until it is taken out again.
    claims = [{"text": c["text"], "evidence": c["evidence"]} for c in draft["claims"]]
    bad = claims[:1] + [{"text": "C-1201 also withdrew $77,000.00 in cash.", "evidence": claims[0]["evidence"]}]
    a = conditions.edit_draft(db, case.approvals[0].id, INES, 1, bad)
    assert a.draft["unsupported"] == 1 and "77,000" in a.draft["claims"][1]["issues"][0]
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, a.id, THEO, "approved", None)
    assert e.value.status == 422
    with pytest.raises(engine.ApprovalError) as e:
        conditions.edit_draft(db, a.id, ANALYST, 1, claims)  # based on the old version
    assert e.value.status == 409
    conditions.edit_draft(db, a.id, INES, 2, claims)
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, a.id, INES, "approved", None)
    assert "edited this narrative" in str(e.value)
    with pytest.raises(engine.ApprovalError) as e:
        engine.decide(db, a.id, THEO, "approved", None, draft_version=1)
    assert e.value.status == 409
    engine.decide(db, a.id, THEO, "approved", None, draft_version=3)
    db.expire_all()
    run = db.get(WorkflowRun, case.id)
    assert run.status == "completed" and set(run.result["filing"]["subjects"]) == RING
    held = {h.account_id for h in db.query(AccountHold)}
    assert held == {a.id for a in db.query(Account).filter(Account.customer_id.in_(RING),
                                                           Account.kind.in_(("checking", "savings")))}


def test_held_payee_stops_a_vendor_payment(client, tokens, db):
    approval = db.query(WorkflowRun).filter_by(subject_id="INV-3003").one().approvals[0]
    conditions.record_callback(db, approval.id, ANALYST, "Accounts desk", True)
    engine.decide(db, approval.id, INES, "approved", None)
    engine.decide(db, approval.id, THEO, "approved", None)
    with SessionLocal() as s:
        run = s.get(WorkflowRun, approval.run_id)
        assert run.result["outcome"] == "stopped" and "hold" in run.summary
    hold = client.get("/api/holds", headers=tokens["approver"]).json()[0]
    body = {"reason": "Court order lifted"}
    assert client.post(f"/api/holds/{hold['id']}/release", json=body, headers=tokens["controller"]).status_code == 403
    assert client.post(f"/api/holds/{hold['id']}/release", json=body, headers=tokens["approver"]).status_code == 200
    assert client.post(f"/api/holds/{hold['id']}/release", json=body, headers=tokens["approver"]).status_code == 404


def test_replay_finds_when_the_ring_could_first_have_been_raised(client, tokens):
    r = client.get("/api/networks/NET-1201/replay", headers=tokens["auditor"]).json()
    first = r["frames"][r["raised"]["frame"]]
    assert first["at"].startswith("2026-10-18T09") and first["events"] == ["$4,310.00 from C-1204 to C-1201"]
    assert {s["key"] for s in first["signals"]} == {"shared_device", "round_trip"}
    assert r["frames"][r["raised"]["frame"] - 1]["score"] < r["report_score"] <= first["score"]
    assert (r["raised"]["transfers_after"], r["raised"]["moved_after"]) == (5, 20_730.0)
    assert client.get("/api/networks/NET-0/replay", headers=tokens["auditor"]).status_code == 404
    assert client.get("/api/networks/NET-1201/replay").status_code == 401


def test_replay_ends_on_the_network_as_it_is_listed(db):
    for n in networks.detect(db):
        r = networks.replay(db, n["id"])
        last, times = r["frames"][-1], [f["at"] for f in r["frames"]]
        assert (last["score"], last["members"], last["moved"], last["transfers"]) == (
            n["score"], len(n["members"]), n["moved"], len(n["transfers"]))
        assert {s["key"]: s["points"] for s in last["signals"]} == {s["key"]: s["points"] for s in n["signals"]}
        assert times == sorted(set(times)) and [f["moved"] for f in r["frames"]] == sorted(f["moved"] for f in r["frames"])
        assert (r["raised"] is None) is all(f["score"] < networks.REPORT_SCORE for f in r["frames"])


def test_replay_knows_nothing_before_it_happened(db):
    """Take the last transfer away and every frame before it stays as it was."""
    before = networks.replay(db, "NET-1201")["frames"]
    last = db.query(Transfer).filter(Transfer.from_customer.in_(RING)).order_by(Transfer.ts.desc()).first()
    db.delete(last)
    db.flush()
    after = networks.replay(db, "NET-1201")["frames"]
    db.rollback()
    cut = next(i for i, f in enumerate(before) if any(f"to {last.to_customer}" in e and "9,950" in e for e in f["events"]))
    # The first frame is 45 days before now, and the clock moved on.
    assert cut > 1 and after[1:cut] == before[1:cut] and after[0]["score"] == before[0]["score"] and after[-1]["score"] < before[-1]["score"]


def test_replay_respects_what_was_ruled_out(client, tokens):
    path = "/api/networks/NET-1201/replay"
    r = client.post("/api/networks/exclusions", json={"ref": "device:D-101", "reason": "Shared at work"}, headers=tokens["analyst"])
    try:
        frames = client.get(path, headers=tokens["analyst"]).json()["frames"]
        assert not any("Pixel" in e for f in frames for e in f["events"])
        assert not any("device:D-101" in link for f in frames for link in f["links"])
    finally:
        client.delete(f"/api/networks/exclusions/{r.json()['id']}", headers=tokens["analyst"])
