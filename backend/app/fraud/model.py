"""Fraud scoring model: gradient-boosted trees with per-feature explanations.

Training data comes from the synthetic generator with a different seed and population than
the demo database. The held-out test population is never seen during training or
threshold selection.

Explanations use tree path attribution (Saabas): walking each tree from root to leaf, the
change in node value at every split is credited to that split's feature. Summed over all
trees, the contributions plus the base value equal the model's log-odds exactly, so the
"why was this flagged" list always adds up to the score the analyst sees.
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score

from app.bank.generator import generate_activity, make_customers
from app.config import get_settings
from app.fraud.features import FEATURE_LABELS, FEATURES, featurize_stream, vector

MODEL_VERSION = "fraud-gbt-1.0"


def model_dir() -> Path:
    return get_settings().data_dir / "models"


def build_dataset(n_customers: int, days: int, seed: int) -> tuple[np.ndarray, np.ndarray, list]:
    customers = make_customers(n_customers, seed=seed, id_offset=50_000 + seed * 1000)
    txns = generate_activity(customers, days=days, seed=seed)
    feats = featurize_stream(txns)
    X, y, raw = [], [], []
    for t, f in zip(txns, feats):
        if f is None:
            continue
        X.append(vector(f))
        y.append(int(t.is_fraud))
        raw.append(f)
    return np.array(X), np.array(y), raw


def rules_baseline(raw: list[dict]) -> np.ndarray:
    """What a typical hand-written rule set flags (used as the comparison baseline)."""
    out = []
    for f in raw:
        amount = math.expm1(f["log_amount"])
        score = 0.0
        if f["foreign"] and amount > 300:
            score += 0.5
        if f["night_time"] and f["online"] and amount > 200:
            score += 0.4
        if f["category_risk"] >= 0.8 and amount > 500:
            score += 0.4
        if f["txns_last_hour"] >= 3:
            score += 0.3
        out.append(min(score, 1.0))
    return np.array(out)


def _metrics_at(y: np.ndarray, scores: np.ndarray, threshold: float) -> dict:
    pred = scores >= threshold
    tp = int((pred & (y == 1)).sum())
    fp = int((pred & (y == 0)).sum())
    fn = int((~pred & (y == 1)).sum())
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    return {
        "threshold": round(float(threshold), 3),
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(2 * precision * recall / (precision + recall), 4) if precision + recall else 0.0,
        "alert_rate": round(float(pred.mean()), 5),
        "false_positives_per_1k": round(fp / len(y) * 1000, 2),
    }


def _recall_at_alert_rate(y, scores, rate) -> float:
    k = max(1, int(len(scores) * rate))
    top = np.argsort(-scores)[:k]
    return float(y[top].sum() / max(1, y.sum()))


def train(verbose: bool = True) -> dict:
    t0 = time.time()
    X_train, y_train, _ = build_dataset(700, 120, seed=11)
    X_dev, y_dev, _ = build_dataset(300, 90, seed=23)
    X_test, y_test, raw_test = build_dataset(500, 90, seed=37)

    clf = GradientBoostingClassifier(
        n_estimators=150, max_depth=3, learning_rate=0.08, subsample=0.8, random_state=7
    )
    clf.fit(X_train, y_train)

    # Choose the operating threshold on the dev set: best F1, so test stays untouched.
    dev_scores = clf.predict_proba(X_dev)[:, 1]
    p, r, th = precision_recall_curve(y_dev, dev_scores)
    f1 = 2 * p * r / np.clip(p + r, 1e-9, None)
    alert_threshold = float(th[int(np.argmax(f1[:-1]))])

    test_scores = clf.predict_proba(X_test)[:, 1]
    rule_scores = rules_baseline(raw_test)
    base_rate = float(y_test.mean())
    model_alert_rate = float((test_scores >= alert_threshold).mean())

    report = {
        "model_version": MODEL_VERSION,
        "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "train_rows": int(len(y_train)),
        "test_rows": int(len(y_test)),
        "test_fraud_rate": round(base_rate, 5),
        "model": {
            "roc_auc": round(float(roc_auc_score(y_test, test_scores)), 4),
            "pr_auc": round(float(average_precision_score(y_test, test_scores)), 4),
            "at_alert_threshold": _metrics_at(y_test, test_scores, alert_threshold),
            "at_block_threshold": _metrics_at(y_test, test_scores, get_settings().fraud_block_score),
            "recall_at_same_alert_volume_as_rules": None,
        },
        "rules_baseline": {
            "roc_auc": round(float(roc_auc_score(y_test, rule_scores)), 4),
            "pr_auc": round(float(average_precision_score(y_test, rule_scores)), 4),
            "at_0_5": _metrics_at(y_test, rule_scores, 0.5),
        },
        "feature_importance": sorted(
            [{"feature": f, "label": FEATURE_LABELS[f], "importance": round(float(w), 4)}
             for f, w in zip(FEATURES, clf.feature_importances_)],
            key=lambda d: -d["importance"],
        ),
        "alert_threshold": round(alert_threshold, 4),
        "training_seconds": round(time.time() - t0, 1),
    }
    rules_rate = report["rules_baseline"]["at_0_5"]["alert_rate"]
    report["model"]["recall_at_same_alert_volume_as_rules"] = round(
        _recall_at_alert_rate(y_test, test_scores, rules_rate), 4)
    report["model"]["alert_rate"] = round(model_alert_rate, 5)

    model_dir().mkdir(parents=True, exist_ok=True)
    joblib.dump({"model": clf, "alert_threshold": alert_threshold, "version": MODEL_VERSION},
                model_dir() / "fraud_model.joblib")
    (model_dir() / "fraud_metrics.json").write_text(json.dumps(report, indent=2))
    load.cache_clear()
    if verbose:
        m = report["model"]
        print(f"fraud model: PR-AUC {m['pr_auc']} ROC-AUC {m['roc_auc']} "
              f"(rules PR-AUC {report['rules_baseline']['pr_auc']}) in {report['training_seconds']}s")
    return report


@dataclass
class FraudModel:
    clf: GradientBoostingClassifier
    alert_threshold: float
    version: str

    def score(self, rows: list[list[float]]) -> np.ndarray:
        return self.clf.predict_proba(np.array(rows))[:, 1]

    def explain(self, row: list[float], top: int = 6) -> dict:
        """Exact log-odds attribution per feature (tree path method)."""
        x = np.array(row, dtype=np.float32).reshape(1, -1)
        contrib = np.zeros(len(FEATURES))
        lr = self.clf.learning_rate
        for est in self.clf.estimators_[:, 0]:
            tree = est.tree_
            node = 0
            while tree.children_left[node] != -1:
                feat = tree.feature[node]
                nxt = (tree.children_left[node] if x[0, feat] <= tree.threshold[node]
                       else tree.children_right[node])
                contrib[feat] += lr * (tree.value[nxt, 0, 0] - tree.value[node, 0, 0])
                node = nxt
        log_odds = float(self.clf.decision_function(x)[0])
        base = log_odds - float(contrib.sum())  # prior log-odds + every tree's root value
        order = np.argsort(-np.abs(contrib))
        items = [
            {"feature": FEATURES[i], "label": FEATURE_LABELS[FEATURES[i]], "value": round(float(row[i]), 3),
             "contribution": round(float(contrib[i]), 3)}
            for i in order[:top] if abs(contrib[i]) > 1e-3
        ]
        return {"base_log_odds": round(base, 3), "log_odds": round(float(log_odds), 3),
                "score": round(1 / (1 + math.exp(-log_odds)), 4), "contributions": items}


@lru_cache
def load() -> FraudModel:
    path = model_dir() / "fraud_model.joblib"
    if not path.exists():
        train(verbose=True)
    bundle = joblib.load(path)
    return FraudModel(bundle["model"], bundle["alert_threshold"], bundle["version"])


def metrics() -> dict:
    path = model_dir() / "fraud_metrics.json"
    if not path.exists():
        load()
    return json.loads(path.read_text())


def describe(contribution: dict) -> str:
    """Human wording for one contribution, used in alerts and the assistant."""
    f, v = contribution["feature"], contribution["value"]
    text = {
        "log_amount": f"amount ${math.expm1(v):,.2f}",
        "amount_vs_typical": f"{v:.1f}x the customer's typical transaction",
        "night_time": "made at night" if v else "made during normal hours",
        "online": "card-not-present" if v else "card present",
        "foreign": "outside the US" if v else "domestic",
        "new_device": "from a new device" if v else "from a known device",
        "category_risk": f"merchant category risk {v:.2f}",
        "first_time_merchant": "first purchase at this merchant" if v else "known merchant",
        "txns_last_hour": f"{int(v)} other transactions in the past hour",
        "spend_24h_vs_typical": f"24h spend {v:.1f}x typical",
        "log_minutes_since_prev": f"{math.expm1(v):.0f} min since previous transaction",
        "country_jump": "country changed within 6 hours" if v else "no country change",
        "atm": "ATM withdrawal" if v else "not an ATM withdrawal",
    }.get(f, f)
    direction = "raises" if contribution["contribution"] > 0 else "lowers"
    return f"{text} ({direction} risk {abs(contribution['contribution']):.2f})"


if __name__ == "__main__":
    print(json.dumps(train(), indent=2))
