"""Export the seeded bank for the static demo (frontend/src/demo).

The demo has no server. Its data and every constant (limits, labels, permissions, price tiers,
policy grids, the fraud model) are written here by the real backend from a throwaway database,
so none of them are typed twice. What the browser computes itself is checked against this
backend by scripts/demo_parity.py.

    uv run python -m scripts.demo_data
"""

from __future__ import annotations

import hashlib
import json
import os
import random
import shutil
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

_tmp = tempfile.mkdtemp(prefix="ledgerline-demo-")
os.environ |= {"DATABASE_URL": f"sqlite:///{_tmp}/demo.db", "DEV_KEYS_FILE": f"{_tmp}/keys.json",
               "LLM_PROVIDER": "mock", "SEED_DEMO_DATA": "true", "APP_ENV": "test"}

import numpy as np  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app import authority, clock, evidence, lending, models, networks  # noqa: E402
from app.api import metrics  # noqa: E402
from app.bank import service  # noqa: E402
from app.bank.seed import DEMO_USERS, seed_all  # noqa: E402
from app.config import BACKEND_DIR, get_settings  # noqa: E402
from app.db import SessionLocal, init_db  # noqa: E402
from app.fraud import features, model, policy  # noqa: E402
from app.llm import client as llm_client  # noqa: E402
from app.security import audit  # noqa: E402
from app.security.auth import PERMISSIONS, Principal  # noqa: E402
from app.workflows import engine, history  # noqa: E402

OUT = BACKEND_DIR.parent / "frontend" / "src" / "demo" / "data"
SHARDS = 16
SETTINGS = ("loan_auto_approve_limit", "invoice_approval_limit", "fraud_block_score", "approval_days",
            "sanctions_approval_days")


def ms(ts: datetime | None) -> str | None:
    return ts and clock.aware(ts).astimezone(timezone.utc).replace(tzinfo=None).isoformat(timespec="milliseconds") + "Z"


def plain(value):
    return ms(value) if isinstance(value, datetime) else value


def seed() -> None:
    """The same database every time: ids come from a fixed seed and nothing records elapsed time."""
    ids = random.Random(20261105)
    models.uuid = SimpleNamespace(uuid4=lambda: uuid.UUID(int=ids.getrandbits(128), version=4))
    engine.time = llm_client.time = SimpleNamespace(time=lambda: 0.0)
    clock.wall = lambda: clock.DEMO_START
    init_db()
    with SessionLocal() as db:
        seed_all(db)


def table(rows, *cols: str) -> dict:
    return {"cols": list(cols), "rows": [[plain(getattr(r, c)) for c in cols] for r in rows]}


def vendor_row(db, v: models.Vendor) -> dict:
    """The account behind the token, and the screening result: a vendor's name does not change here."""
    account = v.bank_token and db.execute(
        select(models.Account.id).where(models.Account.number_token == v.bank_token)).scalar_one_or_none()
    return {"id": v.id, "name": v.name, "country": v.country, "phone": v.phone, "bank_account_last4": v.bank_account_last4,
            "bank_account_changed_at": v.bank_account_changed_at, "callback_verified": v.callback_verified,
            "bank_account_id": account or None, "sanctions": service.sanctions_screen(db, v.name, v.country)}


def shared_refs(customers) -> dict[str, dict]:
    """Phones and addresses stay in the bank. The demo only needs to know which customers share one."""
    out: dict[str, dict] = {}
    for kind in ("phone", "address"):
        same: dict[str, list[str]] = {}
        for c in customers:
            if value := networks._fold(getattr(c, kind) or ""):
                same.setdefault(value, []).append(c.id)
        for value, ids in same.items():
            for i in ids if len(ids) > 1 else []:
                out.setdefault(i, {})[kind] = networks._ref(kind, value)
    return out


def citations(db) -> dict[str, list]:
    """Policy passages per workflow. They depend on the workflow only, not on the case."""
    ines = Principal("ines.admin@ledgerline.example", "Ines Marchetti", "admin")
    history.start(db, "network_case", next(n["id"] for n in networks.detect(db)), ines)
    out: dict[str, list] = {}
    rows = db.execute(select(models.WorkflowRun.workflow, models.WorkflowStep.data).join(
        models.WorkflowStep, models.WorkflowStep.run_id == models.WorkflowRun.id).where(models.WorkflowStep.kind == "rag"))
    for workflow, data in rows:
        assert out.setdefault(workflow, data["citations"]) == data["citations"], "citations differ between runs"
    return out


def constants() -> dict:
    s = get_settings()
    return {
        "start": ms(clock.DEMO_START), "settings": {k: getattr(s, k) for k in SETTINGS},
        "permissions": {k: sorted(v) for k, v in PERMISSIONS.items()}, "titles": engine.TITLES,
        "labels": authority.LABELS, "max_delegation_days": authority.MAX_DELEGATION_BUSINESS_DAYS,
        "signing_roles": sorted(authority.SIGNING_ROLES),
        "lending": {"min_amount": lending.MIN_AMOUNT, "max_amount": lending.MAX_AMOUNT, "terms": lending.TERMS,
                    "min_score": lending.MIN_SCORE, "max_dti": lending.MAX_DTI, "standard_dti": lending.STANDARD_DTI,
                    "max_nsf": lending.MAX_NSF, "min_employment": lending.MIN_EMPLOYMENT,
                    "income_shocks": lending.INCOME_SHOCKS, "debt_shocks": lending.DEBT_SHOCKS,
                    "reason_codes": lending.REASON_CODES, "tiers": service.PRICING_TIERS,
                    "default_apr": service.DEFAULT_APR, "max_loans": lending.MAX_LOANS},
        "networks": {"hub_size": networks.HUB_SIZE, "min_transfer_total": networks.MIN_TRANSFER_TOTAL,
                     "window_days": networks.WINDOW_DAYS, "report_score": networks.REPORT_SCORE},
        "words": evidence.WORDS, "groups": evidence.GROUPS, "scales": evidence.SCALES, "months": evidence.MONTHS,
        "features": {"names": features.FEATURES, "labels": features.FEATURE_LABELS, "category_risk": features.CATEGORY_RISK},
        "policy": {"defaults": policy.DEFAULT_ASSUMPTIONS, "holdout_days": policy.HOLDOUT_DAYS,
                   "review_grid": policy.REVIEW_GRID, "block_grid": policy.BLOCK_GRID, "curve": policy.CURVE},
    }


def daily_flow(db) -> dict:
    """What customers received and spent each day, in cents."""
    flow = {d["date"]: [round(d["money_in"] * 100), round(d["money_out"] * 100)] for d in metrics.cash_flow(db, 120)}
    return {d: v for d, v in flow.items() if any(v)}


def core(db) -> tuple[dict, dict, dict]:
    """What the queue needs at once, and the details of open and of closed cases, fetched when one is opened."""
    every = lambda m: db.execute(select(m)).scalars().all()  # noqa: E731
    customers = every(models.Customer)
    refs = shared_refs(customers)
    for c in customers:
        c.shared = refs.get(c.id)
    logins = db.execute(select(models.DeviceLogin).order_by(models.DeviceLogin.customer_id)).scalars().all()
    runs, waiting, closed = [], {}, {}
    for r in every(models.WorkflowRun):
        a = r.approvals[0] if r.approvals else None
        pending = r.status == "awaiting_approval"
        steps = [{"ord": s.ord, "node": s.node, "label": s.label, "kind": s.kind, "status": s.status, "detail": s.detail,
                  "data": {} if s.kind == "rag" else s.data, "duration_ms": 0, "created_at": ms(s.created_at)} for s in r.steps]
        detail = {"steps": steps, "result": r.result}
        if pending:  # the checkpoint, to continue from
            state = engine.graph(r.workflow).get_state(engine._config(r.id)).values
            detail["state"] = {k: state.get(k) for k in ("ctx", "flags", "blockers", "recommendation")}
        elif a:
            detail["draft"] = a.draft
        (waiting if pending else closed)[r.id] = detail
        runs.append({k: plain(getattr(r, k)) for k in ("id", "workflow", "subject_id", "title", "status", "risk_level",
                     "summary", "provider", "created_by", "created_role", "case_key", "created_at", "updated_at")}
                    | {"result": {k: r.result[k] for k in ("outcome", "amount") if k in (r.result or {})}})
    approvals = [{k: plain(getattr(a, k)) for k in ("id", "run_id", "action", "reasons", "required_role", "amount", "status",
                  "stages", "conditions", "expires_at", "requested_by", "requested_at", "decided_by", "decided_role",
                  "decided_at", "comment")}
                 | {"draft": a.draft if a.status == "pending" else None, "signatures": [
                     {k: plain(getattr(s, k)) for k in ("stage", "authority", "signer", "acting_for", "decision", "comment",
                                                        "draft_version", "signed_at")} for s in a.signatures]}
                 for a in every(models.Approval)]
    head = db.execute(select(models.AuditEvent).order_by(models.AuditEvent.seq.desc()).limit(1)).scalar_one()
    out = {
        "constants": constants(), "citations": {}, "flow": daily_flow(db),
        "users": [{"email": u.email, "name": u.name, "role": u.role, "active": u.active} for u in every(models.User)],
        "customers": table(customers, "id", "name", "ssn_last4", "state", "credit_score", "annual_income", "monthly_debt",
                           "employment_months", "employer", "risk_rating", "pep", "customer_since", "shared"),
        "accounts": table(every(models.Account), "id", "customer_id", "kind", "number_last4", "balance", "status"),
        "holds": table(every(models.AccountHold), "id", "account_id", "run_id", "reason", "placed_at", "released_at"),
        "devices": table(every(models.Device), "id", "label"), "logins": table(logins, "device_id", "customer_id", "first_seen"),
        "transfers": table(every(models.Transfer), "id", "ts", "from_customer", "to_customer", "amount"),
        "vendors": [vendor_row(db, v) for v in every(models.Vendor)],
        "purchase_orders": table(every(models.PurchaseOrder), "id", "vendor_id", "amount", "description", "goods_received"),
        "invoices": table(every(models.Invoice), "id", "vendor_id", "po_id", "invoice_number", "amount", "invoice_date",
                          "due_date", "raw_text", "status"),
        "loans": table(every(models.LoanApplication), "id", "customer_id", "amount", "term_months", "purpose", "status",
                       "submitted_at"),
        "alerts": [{k: plain(getattr(a, k)) for k in ("id", "transaction_id", "customer_id", "score", "contributions",
                                                      "status", "workflow_run_id", "created_at")}
                   | {"transaction": transaction(a.transaction)} for a in every(models.FraudAlert)],
        "grants": table(every(models.AuthorityGrant), "id", "user_email", "authority", "limit", "parent_id", "reason",
                        "starts_at", "expires_at", "revoked_at", "created_by"),
        "policies": table(every(models.FraudPolicy), "version", "status", "review_threshold", "block_threshold",
                          "min_review_amount", "assumptions", "simulation", "note", "proposed_by", "proposed_at",
                          "activated_at"),
        "runs": runs, "approvals": approvals, "audit": {"seq": head.seq, "hash": head.hash},
    }
    return out, waiting, closed


def transaction(t: models.Transaction) -> dict:
    return {"id": t.id, "ts": ms(t.ts), "amount": t.amount, "merchant": t.merchant, "category": t.category,
            "channel": t.channel, "country": t.country, "new_device": t.new_device, "direction": t.direction}


def transactions(db) -> dict[str, dict]:
    """Column by column and split by customer, so opening one customer does not load the bank."""
    names = {k: sorted(set(db.execute(select(getattr(models.Transaction, k))).scalars()))
             for k in ("merchant", "category", "channel", "country")}
    start = int(datetime(2026, 8, 1, tzinfo=timezone.utc).timestamp() * 1000)
    shards = [{"start": start, "names": names, "customers": {}} for _ in range(SHARDS)]
    for t in db.execute(select(models.Transaction).order_by(models.Transaction.customer_id, models.Transaction.ts)).scalars():
        c = shards[int(t.customer_id[2:]) % SHARDS]["customers"].setdefault(
            t.customer_id, {k: [] for k in ("id", "ts", "cents", "score", "flags", *names)})
        at = int(clock.aware(t.ts).timestamp() * 1000 + 1e-6)
        c["id"].append(t.id)
        c["ts"].append(at - sum(c["ts"]) - start if c["ts"] else at - start)
        c["cents"].append(round(t.amount * 100))
        c["score"].append(None if t.fraud_score is None else round(t.fraud_score * 10_000))
        c["flags"].append((t.direction == "credit") + 2 * t.new_device + 4 * t.nsf + 8 * t.is_fraud)
        for k, values in names.items():
            c[k].append(values.index(getattr(t, k)))
    return {f"transactions-{i}": s for i, s in enumerate(shards)}


def fraud_model() -> dict:
    m = model.load()
    trees = []
    for est in m.clf.estimators_[:, 0]:
        t = est.tree_
        trees.append({"left": t.children_left.tolist(), "right": t.children_right.tolist(), "feature": t.feature.tolist(),
                      "threshold": t.threshold.tolist(), "value": t.value[:, 0, 0].tolist()})
    zero = np.zeros((1, len(features.FEATURES)))
    roots = sum(m.clf.learning_rate * t["value"][0] for t in trees)
    contrib = m.clf.learning_rate * sum(t["value"][leaf] for t, leaf in zip(trees, m.clf.apply(zero)[0, :, 0].astype(int)))
    prior = float(m.clf.decision_function(zero)[0]) - contrib
    return {"learning_rate": m.clf.learning_rate, "prior": prior, "roots": roots, "trees": trees}


def replay(db) -> dict:
    """The labelled payments the policy simulator replays, newest day last, and the generator state behind its interval."""
    h = policy.history(db)
    assert (np.diff(h.day) <= 0).all()
    rng = np.random.default_rng(20261105).bit_generator.state["state"]
    return {"end": ms(h.end), "days": np.bincount(h.day).tolist(), "customers": h.customers, "customer": h.customer.tolist(),
            "score": np.rint(h.score * 10_000).astype(int).tolist(), "cents": np.rint(h.amount * 100).astype(int).tolist(),
            "fraud": np.flatnonzero(h.fraud).tolist(), "rng": {k: str(v) for k, v in rng.items()}}


def audit_log(db) -> list:
    """The seeded log with the exact text that was hashed, so the browser can verify the chain."""
    rows = []
    for e in db.execute(select(models.AuditEvent).order_by(models.AuditEvent.seq)).scalars():
        assert e.v == 2
        rows.append([clock.aware(e.ts).replace(tzinfo=None).isoformat(timespec="microseconds"), e.actor, e.role, e.action,
                     e.resource_type, e.resource_id, e.outcome,
                     json.dumps(e.details, sort_keys=True, separators=(",", ":")), e.ip, e.hash])
    assert audit.verify_chain(db)["valid"]
    return rows


# The examples of the page, then questions of the evaluation set.
EXAMPLES = ["Who approves a $14,000 invoice?", "What is the maximum DTI for a personal loan?", "When must a SAR be filed?",
            "What was net income in Q3 2026?"]


def documents(client, head: dict) -> tuple[list, list]:
    docs = [client.get(f"/api/documents/{d['id']}", headers=head).json()
            for d in client.get("/api/documents", headers=head).json()]
    asked = [json.loads(line) for line in (BACKEND_DIR / "eval" / "rag_eval.jsonl").read_text().splitlines() if line.strip()]
    questions = EXAMPLES + [q["question"] for q in asked if q["split"] == "test"]
    answers = [client.post("/api/ask", json={"question": q}, headers=head).json() for q in dict.fromkeys(questions)]
    for a in answers:
        del a["retrieval"], a["latency_ms"], a["id"]
    return docs, answers


def export() -> dict[str, object]:
    seed()
    with SessionLocal() as db:
        first, waiting, closed = core(db)
        files = {"runs-open": waiting, "runs-closed": closed, "audit": audit_log(db), "model": fraud_model()} | transactions(db)
        first["citations"] = citations(db)
        files["replay"] = replay(db)
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as client:
        login = {"email": DEMO_USERS[0][0], "password": client.get("/api/auth/demo-users").json()[0]["password"]}
        head = {"Authorization": f"Bearer {client.post('/api/auth/login', json=login).json()['access_token']}"}
        files["documents"], files["answers"] = documents(client, head)
        files["quality"] = client.get("/api/metrics/models", headers=head).json()
    first["build"] = hashlib.sha256(json.dumps([first, files["audit"]], sort_keys=True).encode()).hexdigest()[:16]
    return {"core": first} | files


def main() -> None:
    files = export()
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    for name, value in files.items():
        (OUT / f"{name}.json").write_text(json.dumps(value, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"{len(files)} files in {OUT}", file=sys.stderr)


if __name__ == "__main__":
    main()
