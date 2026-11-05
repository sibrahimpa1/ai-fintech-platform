"""RAG evaluation on the labeled question set (eval/rag_eval.jsonl).

    uv run python -m eval.run_eval              # test split, writes eval/results.{md,json}
    uv run python -m eval.run_eval --split dev  # the split thresholds are tuned on
    uv run python -m eval.run_eval --check      # CI quality gate (non-zero exit on regression)

Retrieval is scored for four configurations (BM25, dense, hybrid, hybrid + reranker).
The full answer pipeline (abstain gate, generation, verification) is scored for the
production configuration with the offline answerer, so the numbers are reproducible
without an API key. A passage "contains the answer" when it contains every key fact
verbatim; an answer is correct when it contains every key fact and was not refused.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path

EVAL_DIR = Path(__file__).resolve().parent

GATES = {  # regression guards on the test split (offline answerer); CI fails below these
    "passage_hit@5": 0.95,
    "answer_accuracy": 0.70,
    "citation_precision": 0.90,
    "abstain_unanswerable": 0.20,
    "false_refusal_rate_max": 0.15,
}


def load_items(split: str) -> list[dict]:
    items = [json.loads(line) for line in (EVAL_DIR / "rag_eval.jsonl").read_text().splitlines() if line.strip()]
    return [i for i in items if split == "all" or i["split"] == split]


def _contains_all(text: str, facts: list[str]) -> bool:
    low = text.lower()
    return all(f.lower() in low for f in facts)


def setup_db(provider: str = "mock"):
    """Fresh SQLite database with the corpus indexed, isolated from the app's own data."""
    tmp = tempfile.mkdtemp(prefix="ledgerline-eval-")
    os.environ["DATABASE_URL"] = f"sqlite:///{tmp}/eval.db"
    os.environ["LLM_PROVIDER"] = provider
    from app.config import get_settings

    get_settings.cache_clear()
    from app.db import SessionLocal, init_db, reset_engine
    from app.rag.ingest import ingest_corpus

    reset_engine()
    init_db()
    db = SessionLocal()
    ingest_corpus(db)
    return db


def retrieval_metrics(db, items: list[dict]) -> dict:
    from app.rag.retriever import search

    configs = {
        "bm25": dict(method="bm25", rerank=False),
        "dense": dict(method="dense", rerank=False),
        "hybrid": dict(method="hybrid", rerank=False),
        "hybrid + rerank": dict(method="hybrid", rerank=True),
    }
    answerable = [i for i in items if i["answerable"]]
    out = {}
    for name, kw in configs.items():
        doc1 = doc5 = hit1 = hit5 = 0
        rr = []
        for item in answerable:
            hits = search(db, item["question"], k=5, **kw)
            docs = [h.document_id for h in hits]
            doc1 += bool(docs[:1] == [item["doc_id"]])
            doc5 += item["doc_id"] in docs
            ranks = [r for r, h in enumerate(hits, start=1)
                     if h.document_id == item["doc_id"] and _contains_all(h.text, item["key_facts"])]
            hit1 += bool(ranks and ranks[0] == 1)
            hit5 += bool(ranks)
            rr.append(1 / ranks[0] if ranks else 0.0)
        n = len(answerable)
        out[name] = {
            "doc_recall@1": round(doc1 / n, 4),
            "doc_recall@5": round(doc5 / n, 4),
            "passage_hit@1": round(hit1 / n, 4),
            "passage_hit@5": round(hit5 / n, 4),
            "mrr": round(statistics.mean(rr), 4),
        }
    return out


def answer_metrics(db, items: list[dict], min_score: float | None = None,
                   provider: str = "mock") -> tuple[dict, list[dict]]:
    from app.llm.client import LLMGateway
    from app.rag.answer import answer_question

    llm = LLMGateway(provider)
    rows = []
    for item in items:
        t = time.time()
        a = answer_question(db, item["question"], llm=llm, persist=False, min_score=min_score)
        cited_docs = [c["document_id"] for c in a.citations]
        rows.append({
            "id": item["id"],
            "question": item["question"],
            "answerable": item["answerable"],
            "refused": a.refused,
            "correct": item["answerable"] and not a.refused and _contains_all(a.answer, item["key_facts"]),
            "cited_correct_doc": [d == item["doc_id"] for d in cited_docs],
            "cites_supporting_passage": any(_contains_all(c["text"], item["key_facts"]) for c in a.citations)
            if item["answerable"] else None,
            "grounded": a.grounded,
            "top_relevance": a.retrieval[0]["score"] if a.retrieval else None,
            "latency_ms": int((time.time() - t) * 1000),
            "answer": a.answer,
        })
    ans = [r for r in rows if r["answerable"]]
    unans = [r for r in rows if not r["answerable"]]
    answered = [r for r in ans if not r["refused"]]
    cites = [c for r in answered for c in r["cited_correct_doc"]]
    metrics = {
        "questions": len(rows),
        "answerable": len(ans),
        "unanswerable": len(unans),
        "answer_accuracy": round(sum(r["correct"] for r in ans) / max(1, len(ans)), 4),
        "citation_precision": round(sum(cites) / max(1, len(cites)), 4),
        "cites_supporting_passage": round(sum(bool(r["cites_supporting_passage"]) for r in answered)
                                          / max(1, len(answered)), 4),
        "abstain_unanswerable": round(sum(r["refused"] for r in unans) / max(1, len(unans)), 4),
        "false_refusal_rate": round(sum(r["refused"] for r in ans) / max(1, len(ans)), 4),
        "grounded_rate": round(sum(r["grounded"] for r in answered) / max(1, len(answered)), 4),
        "latency_p50_ms": int(statistics.median(r["latency_ms"] for r in rows)),
    }
    return metrics, rows


def to_markdown(split: str, retrieval: dict, answers: dict, rows: list[dict], provider: str = "mock") -> str:
    who = "Claude (claude-opus-5-5)" if provider == "anthropic" else "Offline extractive answerer"
    lines = [f"# RAG evaluation ({split} split)", "",
             f"{answers['questions']} questions: {answers['answerable']} answerable, "
             f"{answers['unanswerable']} unanswerable. {who}, production retrieval settings.", "",
             "## Retrieval", "",
             "| Method | Doc recall@1 | Doc recall@5 | Passage hit@1 | Passage hit@5 | MRR |",
             "| --- | ---: | ---: | ---: | ---: | ---: |"]
    for name, m in retrieval.items():
        lines.append(f"| {name} | {m['doc_recall@1']:.1%} | {m['doc_recall@5']:.1%} | {m['passage_hit@1']:.1%} "
                     f"| {m['passage_hit@5']:.1%} | {m['mrr']:.3f} |")
    lines += ["", "## Answers", "", "| Metric | Value |", "| --- | ---: |"]
    labels = {
        "answer_accuracy": "Answer contains every key fact",
        "citation_precision": "Citations pointing to the right document",
        "cites_supporting_passage": "Answers citing a passage that contains the facts",
        "abstain_unanswerable": "Unanswerable questions correctly declined",
        "false_refusal_rate": "Answerable questions wrongly declined",
        "grounded_rate": "Answers passing verification (numbers + support)",
    }
    for key, label in labels.items():
        lines.append(f"| {label} | {answers[key]:.1%} |")
    lines.append(f"| Median latency (retrieval + rerank + answer + verify) | {answers['latency_p50_ms']} ms |")
    misses = [r for r in rows if (r["answerable"] and not r["correct"]) or (not r["answerable"] and not r["refused"])]
    lines += ["", f"## Misses ({len(misses)})", ""]
    for r in misses:
        kind = "answered an unanswerable question" if not r["answerable"] else (
            "declined" if r["refused"] else "missing key fact")
        lines.append(f"- `{r['id']}` {kind}: {r['question']}")
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="test", choices=["dev", "test", "all"])
    ap.add_argument("--check", action="store_true", help="fail if test metrics fall below the gates")
    ap.add_argument("--provider", default="mock", choices=["mock", "anthropic"],
                    help="answer generator: offline (default, used by CI) or Claude (needs ANTHROPIC_API_KEY)")
    args = ap.parse_args()

    db = setup_db(args.provider)
    items = load_items(args.split)
    retrieval = retrieval_metrics(db, items)
    answers, rows = answer_metrics(db, items, provider=args.provider)
    report = {"split": args.split, "provider": args.provider, "retrieval": retrieval, "answers": answers,
              "gates": GATES}

    md = to_markdown(args.split, retrieval, answers, rows, args.provider)
    print(md)
    if args.split == "test" and not args.check:
        suffix = "" if args.provider == "mock" else f"-{args.provider}"
        (EVAL_DIR / f"results{suffix}.md").write_text(md)
        (EVAL_DIR / f"results{suffix}.json").write_text(json.dumps(report | {"rows": rows}, indent=2))

    if args.check:
        prod = retrieval["hybrid + rerank"]
        failures = []
        if prod["passage_hit@5"] < GATES["passage_hit@5"]:
            failures.append(f"passage_hit@5 {prod['passage_hit@5']} < {GATES['passage_hit@5']}")
        for key in ("answer_accuracy", "citation_precision", "abstain_unanswerable"):
            if answers[key] < GATES[key]:
                failures.append(f"{key} {answers[key]} < {GATES[key]}")
        if answers["false_refusal_rate"] > GATES["false_refusal_rate_max"]:
            failures.append(f"false_refusal_rate {answers['false_refusal_rate']} > {GATES['false_refusal_rate_max']}")
        if failures:
            print("QUALITY GATE FAILED:\n- " + "\n- ".join(failures))
            return 1
        print("Quality gate passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
