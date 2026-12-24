"""Fraud decision policy: what happens to a transaction at a given score, and what a change
would have cost.

A policy has two thresholds. At or above `block` the payment is declined on the spot; between
`review` and `block` it goes to the review queue; below, it passes. The simulator replays
labelled transactions through a candidate policy with the team's real constraint, a fixed
number of reviews a day: work beyond it is not looked at in time, so lowering the threshold
stops helping once the queue is full.

The recommendation is searched on the older part of the history and reported on the most
recent 30 days, which the search never saw. The interval around the saving comes from
resampling customers, because one customer's transactions are not independent.
"""

from __future__ import annotations

import threading
from datetime import datetime, timedelta

import numpy as np
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app import authority, clock
from app.config import get_settings
from app.models import AuthorityGrant, FraudPolicy, PlatformMeta, Transaction
from app.security import audit
from app.security.auth import Principal

DEFAULT_ASSUMPTIONS = {"review_cost": 6.0, "false_block_cost": 45.0, "reviews_per_day": 6, "review_catch_rate": 0.9}
HOLDOUT_DAYS = 30
_cache: dict[str, tuple] = {}
_lock = threading.Lock()


class PolicyError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def active(db: Session) -> FraudPolicy:
    policy = db.execute(select(FraudPolicy).where(FraudPolicy.status == "active")).scalar_one_or_none()
    if policy is None:
        from app.fraud.model import load

        policy = FraudPolicy(version=1, status="active", review_threshold=round(load().alert_threshold, 3),
                             block_threshold=get_settings().fraud_block_score, min_review_amount=0,
                             assumptions=DEFAULT_ASSUMPTIONS, proposed_by="system", note="Starting policy",
                             activated_at=clock.now())
    return policy


def ensure_first(db: Session) -> None:
    if db.execute(select(FraudPolicy.version).limit(1)).first() is None:
        first = active(db)
        first.proposed_at = first.activated_at = clock.DEMO_START - timedelta(days=120) \
            if get_settings().seed_demo_data else clock.now()
        db.add(first)
        db.commit()


def decide(policy: FraudPolicy, score: float, amount: float) -> str:
    if score >= policy.block_threshold:
        return "block"
    if score >= policy.review_threshold and amount >= (policy.min_review_amount or 0):
        return "review"
    return "allow"


# ---------------------------------------------------------------- history

class History:
    """Labelled, scored card payments as arrays."""

    def __init__(self, rows: list):
        self.score = np.array([r.fraud_score for r in rows])
        self.amount = np.array([r.amount for r in rows])
        self.fraud = np.array([bool(r.is_fraud) for r in rows])
        stamps = [clock.aware(r.ts) for r in rows]
        self.end = max(stamps)
        self.day = np.array([(self.end - s).days for s in stamps])  # 0 is the most recent day
        ids = sorted({r.customer_id for r in rows})
        index = {c: i for i, c in enumerate(ids)}
        self.customer = np.array([index[r.customer_id] for r in rows])
        self.customers = len(ids)
        self.start = min(stamps)

    def window(self, recent: bool) -> np.ndarray:
        return self.day < HOLDOUT_DAYS if recent else self.day >= HOLDOUT_DAYS


def history(db: Session) -> History:
    """Labels arrive late (chargebacks), so only transactions up to the labelling date count."""
    meta = db.get(PlatformMeta, "fraud_labels_through")
    through = meta.value["ts"] if meta else clock.DEMO_START.isoformat()
    key = f"{db.get_bind().url}|{through}"
    with _lock:
        if key not in _cache:
            rows = db.execute(select(Transaction.fraud_score, Transaction.amount, Transaction.is_fraud, Transaction.ts,
                                     Transaction.customer_id)
                              .where(Transaction.direction == "debit", Transaction.fraud_score.is_not(None),
                                     Transaction.ts <= datetime.fromisoformat(through))).all()
            if not rows:
                raise PolicyError(409, "There are no labelled transactions to replay")
            _cache.clear()
            _cache[key] = History(rows)
        return _cache[key]


# ---------------------------------------------------------------- replay

def _replay(h: History, mask: np.ndarray, review: float, block: float, min_amount: float, a: dict) -> dict:
    score, amount, fraud, day, customer = (x[mask] for x in (h.score, h.amount, h.fraud, h.day, h.customer))
    blocked = score >= block
    queued = ~blocked & (score >= review) & (amount >= min_amount)
    # Reviewers take the highest scores first; each day's work beyond capacity is not reached.
    idx = np.flatnonzero(queued)
    order = idx[np.lexsort((-score[idx], day[idx]))]
    days = day[order]
    starts = np.flatnonzero(np.r_[True, days[1:] != days[:-1]]) if len(days) else np.array([], dtype=int)
    rank = np.arange(len(days)) - np.repeat(starts, np.diff(np.r_[starts, len(days)])) if len(days) else np.array([])
    reviewed = np.zeros(len(score), dtype=bool)
    reviewed[order[rank < a["reviews_per_day"]]] = True
    stopped = np.where(fraud, amount * (blocked + reviewed * a["review_catch_rate"]), 0.0)
    loss = np.where(fraud, amount, 0.0) - stopped
    false_block = blocked & ~fraud
    cost = loss + reviewed * a["review_cost"] + false_block * a["false_block_cost"]
    return {"cost": cost, "loss": loss, "stopped": stopped, "blocked": blocked, "queued": queued, "reviewed": reviewed,
            "false_block": false_block, "fraud": fraud, "amount": amount, "customer": customer, "day": day}


def _summary(r: dict) -> dict:
    n_days = int(r["day"].max() - r["day"].min()) + 1 if len(r["day"]) else 1
    fraud_total = float(r["amount"][r["fraud"]].sum())
    caught = r["fraud"] & (r["blocked"] | r["reviewed"])
    per_day = np.bincount(r["day"][r["queued"]] - r["day"].min(), minlength=n_days) if r["queued"].any() else np.zeros(n_days)
    return {
        "days": n_days, "transactions": len(r["amount"]), "cost": round(float(r["cost"].sum()), 2),
        "fraud_total": round(fraud_total, 2), "fraud_loss": round(float(r["loss"].sum()), 2),
        "fraud_stopped": round(float(r["stopped"].sum()), 2),
        "catch_rate": round(float(caught.sum() / max(1, r["fraud"].sum())), 4),
        "value_stopped_rate": round(float(r["stopped"].sum() / fraud_total), 4) if fraud_total else 0.0,
        "blocked": int(r["blocked"].sum()), "false_blocks": int(r["false_block"].sum()),
        "customers_interrupted": len(np.unique(r["customer"][r["false_block"]])),
        "queued": int(r["queued"].sum()), "reviewed": int(r["reviewed"].sum()),
        "not_reached": int(r["queued"].sum() - r["reviewed"].sum()),
        "queue_per_day": round(float(per_day.mean()), 1), "busiest_day": int(per_day.max()),
    }


def _interval(h: History, a: dict, b: dict, rounds: int = 400) -> tuple[float, float]:
    """90% interval for cost(a) - cost(b), resampling customers."""
    diff = np.bincount(a["customer"], weights=a["cost"] - b["cost"], minlength=h.customers)
    rng = np.random.default_rng(20261105)
    totals = diff[rng.integers(0, h.customers, size=(rounds, h.customers))].sum(axis=1)
    lo, hi = np.percentile(totals, [5, 95])
    return round(float(lo), 2), round(float(hi), 2)


REVIEW_GRID = (0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7)
CURVE = (0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)
BLOCK_GRID = (0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98)


def recommend(h: History, a: dict, min_amount: float) -> dict:
    train = h.window(recent=False)
    best = min(((float(_replay(h, train, r, b, m, a)["cost"].sum()), r, b, m)
                for r in REVIEW_GRID for b in BLOCK_GRID if r < b for m in {0.0, float(min_amount), 50.0}))
    return {"review_threshold": best[1], "block_threshold": best[2], "min_review_amount": best[3]}


def simulate(db: Session, review: float, block: float, min_amount: float, assumptions: dict) -> dict:
    a = DEFAULT_ASSUMPTIONS | assumptions
    h, now = history(db), active(db)
    recent = h.window(recent=True)
    candidate = _replay(h, recent, review, block, min_amount, a)
    current = _replay(h, recent, now.review_threshold, now.block_threshold, now.min_review_amount or 0, a)
    rec = recommend(h, a, min_amount)
    rec_run = _replay(h, recent, rec["review_threshold"], rec["block_threshold"], rec["min_review_amount"], a)
    curve = []
    for r in CURVE:
        point = _summary(_replay(h, recent, float(r), max(block, float(r)), min_amount, a))
        curve.append({"review_threshold": float(r), **{k: point[k] for k in ("cost", "fraud_loss", "queue_per_day",
                                                                             "catch_rate", "false_blocks")}})
    lo, hi = _interval(h, current, candidate)
    rlo, rhi = _interval(h, current, rec_run)
    return {
        "window": {"from": (h.end - timedelta(days=HOLDOUT_DAYS)).date().isoformat(), "to": h.end.date().isoformat()},
        "assumptions": a,
        "candidate": {"review_threshold": review, "block_threshold": block, "min_review_amount": min_amount,
                      **_summary(candidate)},
        "current": {"version": now.version, "review_threshold": now.review_threshold,
                    "block_threshold": now.block_threshold, "min_review_amount": now.min_review_amount or 0,
                    **_summary(current)},
        "saving": {"value": round(float(current["cost"].sum() - candidate["cost"].sum()), 2), "low": lo, "high": hi},
        "recommended": rec | {"cost": round(float(rec_run["cost"].sum()), 2),
                              "saving": {"value": round(float(current["cost"].sum() - rec_run["cost"].sum()), 2),
                                         "low": rlo, "high": rhi}},
        "curve": curve,
    }


# ---------------------------------------------------------------- versions

def propose(db: Session, user: Principal, review: float, block: float, min_amount: float, assumptions: dict,
            note: str, ip: str | None = None) -> FraudPolicy:
    if not review < block:
        raise PolicyError(422, "The review threshold has to be below the block threshold")
    sim = simulate(db, review, block, min_amount, assumptions)
    ensure_first(db)
    with audit.serialized(db):
        if db.execute(select(FraudPolicy.version).where(FraudPolicy.status == "proposed")).first():
            db.rollback()
            raise PolicyError(409, "Another proposal is waiting for a decision")
        latest = db.execute(select(FraudPolicy.version).order_by(FraudPolicy.version.desc()).limit(1)).scalar_one()
        policy = FraudPolicy(version=latest + 1, review_threshold=review, block_threshold=block,
                             min_review_amount=min_amount, assumptions=sim["assumptions"], note=note.strip()[:300],
                             simulation={k: sim[k] for k in ("window", "candidate", "current", "saving")},
                             proposed_by=user.email)
        db.add(policy)
        db.flush()
        audit.record(db, actor=user.email, role=user.role, action="fraud_policy.proposed", resource_type="fraud_policy",
                     resource_id=str(policy.version), ip=ip,
                     details={"review": review, "block": block, "min_review_amount": min_amount, "note": policy.note})
    return policy


def can_decide(db: Session, user: Principal, policy: FraudPolicy) -> tuple[bool, str | None]:
    grants = [g for g, _ in authority.Signer(db, user).grants if g.authority == "fraud_policy"]
    if not grants:
        return False, "Needs the Fraud Policy Owner"
    if policy.proposed_by == user.email:
        return False, "You proposed this, so someone else has to approve"
    if all(g.parent_id and db.get(AuthorityGrant, g.parent_id).user_email == policy.proposed_by for g in grants):
        return False, "You would be acting for the person who proposed this"
    return True, None


def settle(db: Session, user: Principal, version: int, approve: bool, ip: str | None = None) -> FraudPolicy:
    with audit.serialized(db):
        policy = db.get(FraudPolicy, version, populate_existing=True)
        if policy is None or policy.status != "proposed":
            db.rollback()
            raise PolicyError(404 if policy is None else 409, "There is no open proposal with this version")
        ok, why = can_decide(db, user, policy)
        if not ok:
            audit.record(db, actor=user.email, role=user.role, action="fraud_policy.denied", outcome="denied",
                         resource_type="fraud_policy", resource_id=str(version), ip=ip, details={"reason": why})
            raise PolicyError(403, why)
        if approve:
            db.execute(update(FraudPolicy).where(FraudPolicy.status == "active").values(status="retired"))
            policy.activated_at = clock.now()
        policy.status = "active" if approve else "rejected"
        audit.record(db, actor=user.email, role=user.role, resource_type="fraud_policy", resource_id=str(version), ip=ip,
                     action="fraud_policy.activated" if approve else "fraud_policy.rejected",
                     details={"review": policy.review_threshold, "block": policy.block_threshold})
    return policy


def withdraw(db: Session, user: Principal, version: int, ip: str | None = None) -> FraudPolicy:
    with audit.serialized(db):
        policy = db.get(FraudPolicy, version, populate_existing=True)
        if policy is None or policy.status != "proposed" or policy.proposed_by != user.email:
            db.rollback()
            raise PolicyError(409, "Only your own open proposal can be withdrawn")
        policy.status = "rejected"
        audit.record(db, actor=user.email, role=user.role, action="fraud_policy.withdrawn", ip=ip,
                     resource_type="fraud_policy", resource_id=str(version))
    return policy
