"""Tune the abstain threshold and offline-answerer settings on the DEV split only.

    uv run python -m eval.tune

Answers are generated once per answerer setting with the abstain gate disabled; each
threshold is then simulated from the recorded top relevance score. The objective rewards
correct answers and correct refusals equally per question, and penalizes answering an
unanswerable question twice as much as declining an answerable one (a confident wrong
answer about a financial policy costs more than "I don't know").
"""

from __future__ import annotations

import itertools

from app.rag import answer as answer_mod
from eval.run_eval import answer_metrics, load_items, setup_db


def objective(rows, threshold):
    score = 0.0
    for r in rows:
        refused = r["refused"] or r["top_relevance"] is None or r["top_relevance"] < threshold
        if r["answerable"]:
            score += 1.0 if (r["correct"] and not refused) else (-0.25 if refused else 0.0)
        else:
            score += 1.0 if refused else -2.0
    return score / len(rows)


def main():
    db = setup_db()
    items = load_items("dev")
    results = []
    for max_s, margin in itertools.product([2], [2.0]):
        answer_mod.EXTRACT_MAX_SENTENCES, answer_mod.EXTRACT_MARGIN = max_s, margin
        _, rows = answer_metrics(db, items, min_score=-99)
        for t in [x / 4 for x in range(-28, 13)]:
            results.append((objective(rows, t), max_s, margin, t))
        best = max((r for r in results if r[1] == max_s and r[2] == margin), key=lambda r: r[0])
        print(f"sentences={max_s} margin={margin}: best objective {best[0]:.3f} at threshold {best[3]}", flush=True)
    # Ties go to the shorter, more permissive setting (fewer sentences, smaller margin,
    # lower thresholds), so a gate is only as strict as the dev data justifies.
    obj, max_s, margin, t = max(results, key=lambda r: (round(r[0], 6), -r[1], -r[2], -r[3]))
    print(f"\nBEST: EXTRACT_MAX_SENTENCES={max_s} EXTRACT_MARGIN={margin} min_answer_score={t} (objective {obj:.3f})")


if __name__ == "__main__":
    main()
