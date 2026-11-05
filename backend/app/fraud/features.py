"""Fraud features, computed from a customer's own transaction history.

The same code path builds training features (streaming over a sorted history) and
real-time features (one new transaction against the customer's recent history), so
training and serving cannot drift apart.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from statistics import median

# Merchant-category risk maintained by the fraud team (resale value, irreversibility).
CATEGORY_RISK = {
    "gift_cards": 1.0, "crypto": 1.0, "electronics": 0.8, "travel": 0.5, "cash": 0.5,
    "shopping": 0.3, "entertainment": 0.1, "dining": 0.1, "groceries": 0.05, "fuel": 0.1,
    "transport": 0.05, "utilities": 0.0, "health": 0.05,
}

FEATURES = [
    "log_amount",
    "amount_vs_typical",
    "night_time",
    "online",
    "atm",
    "foreign",
    "new_device",
    "category_risk",
    "first_time_merchant",
    "txns_last_hour",
    "spend_24h_vs_typical",
    "log_minutes_since_prev",
    "country_jump",
]

FEATURE_LABELS = {
    "log_amount": "Transaction amount",
    "amount_vs_typical": "Amount vs. customer's typical spend",
    "night_time": "Time of day (00:00-05:59 or 23:00+)",
    "online": "Card-not-present (online)",
    "atm": "ATM withdrawal",
    "foreign": "Transaction outside the US",
    "new_device": "New device or browser",
    "category_risk": "Merchant category risk",
    "first_time_merchant": "First purchase at this merchant",
    "txns_last_hour": "Transactions in the last hour",
    "spend_24h_vs_typical": "24h spend vs. typical",
    "log_minutes_since_prev": "Time since previous transaction",
    "country_jump": "Country changed within 6 hours",
}


@dataclass
class History:
    amounts: deque = field(default_factory=lambda: deque(maxlen=40))
    recent: deque = field(default_factory=deque)  # (ts, amount, country) within 24h
    merchants: set = field(default_factory=set)
    last_ts: datetime | None = None
    last_country: str = "US"

    def typical(self) -> float:
        return median(self.amounts) if len(self.amounts) >= 5 else 60.0


def compute(history: History, ts: datetime, amount: float, merchant: str, category: str,
            channel: str, country: str, new_device: bool) -> dict[str, float]:
    while history.recent and ts - history.recent[0][0] > timedelta(hours=24):
        history.recent.popleft()
    typical = history.typical()
    last_hour = sum(1 for t, _, _ in history.recent if ts - t <= timedelta(hours=1))
    spend_24h = sum(a for _, a, _ in history.recent) + amount
    minutes = (ts - history.last_ts).total_seconds() / 60 if history.last_ts else 24 * 60
    jump = any(c != country for t, _, c in history.recent if ts - t <= timedelta(hours=6))
    return {
        "log_amount": math.log1p(amount),
        "amount_vs_typical": amount / typical,
        "night_time": float(ts.hour < 6 or ts.hour >= 23),
        "online": float(channel == "online"),
        "atm": float(channel == "atm"),
        "foreign": float(country != "US"),
        "new_device": float(new_device),
        "category_risk": CATEGORY_RISK.get(category, 0.2),
        "first_time_merchant": float(merchant not in history.merchants),
        "txns_last_hour": float(last_hour),
        "spend_24h_vs_typical": spend_24h / typical,
        "log_minutes_since_prev": math.log1p(max(0.0, minutes)),
        "country_jump": float(jump),
    }


def update(history: History, ts: datetime, amount: float, merchant: str, country: str) -> None:
    history.amounts.append(amount)
    history.recent.append((ts, amount, country))
    history.merchants.add(merchant)
    history.last_ts = ts
    history.last_country = country


def featurize_stream(txns) -> list[dict[str, float]]:
    """Features for every debit in a time-sorted list of generator `Txn`s (or ORM rows)."""
    histories: dict[str, History] = {}
    rows = []
    for t in txns:
        if t.direction != "debit":
            rows.append(None)
            continue
        h = histories.setdefault(t.customer_id, History())
        rows.append(compute(h, t.ts, t.amount, t.merchant, t.category, t.channel, t.country, t.new_device))
        update(h, t.ts, t.amount, t.merchant, t.country)
    return rows


def vector(features: dict[str, float]) -> list[float]:
    return [features[name] for name in FEATURES]
