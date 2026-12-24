"""Grounded answers with citations, and the checks that keep them honest.

Pipeline for every question:
1. Hybrid retrieval of the top passages.
2. Abstain gate: if the best passage is not similar enough to the question, the assistant
   says the documents do not cover it instead of answering (threshold tuned on the dev
   split of the eval set).
3. Generation: Claude answers only from the numbered passages, as a list of sentences each
   carrying the passage numbers it relies on (structured JSON output). Offline, a
   deterministic extractive answerer picks the best-supported sentences instead.
4. Verification, independent of the generator:
   - every citation must point to a passage that was actually provided;
   - every number, amount, percentage and duration in a sentence must appear in the
     passages it cites (the most damaging hallucination in finance is a wrong number);
   - the sentence must be semantically close to its cited passage.
   Sentences that fail are flagged in the response and the answer is marked ungrounded.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field

import numpy as np
from sqlalchemy.orm import Session

from app.config import get_settings
from app.llm.client import LLMError, LLMGateway
from app.models import AnswerRecord
from app.rag.bm25 import tokenize
from app.rag.embeddings import load_embedder
from app.rag.retriever import Hit, search

REFUSAL = ("I could not find this in the indexed documents, so I won't guess. "
           "Try rephrasing, or check with the document owner.")

SYSTEM = """You are the document assistant for {company}'s finance, credit, payments and compliance teams.
Answer the question using ONLY the numbered passages in <passages>. Rules:
- Every sentence must cite the passage numbers that support it.
- Copy numbers, amounts, percentages, dates and role names exactly as written in the passages.
- If the passages do not contain the answer, set answerable to false and return no sentences.
  Do not use outside knowledge, and do not guess.
- Be concise: 1-4 sentences. No preamble.
This is internal reference information, not financial advice to customers."""

SCHEMA = {
    "type": "object",
    "properties": {
        "answerable": {"type": "boolean"},
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "citations": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["text", "citations"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["answerable", "sentences"],
    "additionalProperties": False,
}

NUMBER = re.compile(r"\$?\d[\d,]*(?:\.\d+)?(?:%| ?(?:million|billion|bps|basis points))?")
# Offline answerer settings (tuned on the dev split by eval/tune.py)
EXTRACT_MAX_SENTENCES = 2
EXTRACT_MARGIN = 2.0

SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z(\"'])")


@dataclass
class Sentence:
    text: str
    citations: list[int]
    supported: bool = True
    issues: list[str] = field(default_factory=list)


@dataclass
class Answer:
    question: str
    answer: str
    sentences: list[Sentence]
    citations: list[dict]
    refused: bool
    grounded: bool
    support_score: float
    provider: str
    latency_ms: int
    retrieval: list[dict]
    id: str | None = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "question": self.question,
            "answer": self.answer,
            "sentences": [s.__dict__ for s in self.sentences],
            "citations": self.citations,
            "refused": self.refused,
            "grounded": self.grounded,
            "support_score": round(self.support_score, 3),
            "provider": self.provider,
            "latency_ms": self.latency_ms,
            "retrieval": self.retrieval,
        }


def _numbers(text: str) -> set[str]:
    out = set()
    for m in NUMBER.findall(text):
        n = m.replace(",", "").replace("$", "").strip()
        n = re.sub(r"\s+", " ", n)
        if re.fullmatch(r"\d{4}", n) and 1900 < int(n) < 2100:
            continue  # years are references, not claims
        if n in {"1", "2", "3", "4", "5", "6", "7", "8", "9", "10"} and "%" not in m and "$" not in m:
            continue  # small counts/list numbers are too noisy to check
        out.add(n.split(" ")[0].rstrip("%") + ("%" if "%" in n else ""))
    return out


def split_sentences(text: str) -> list[str]:
    parts = []
    for para in re.split(r"\n+", text):
        parts += [p.strip() for p in SENT_SPLIT.split(para) if len(p.strip()) > 20]
    return parts


def extractive_answer(question: str, hits: list[Hit]) -> dict:
    """Offline answerer: pick the passage sentences a cross-encoder rates as best answering
    the question. Deterministic, so the eval runs identically in CI without an API key."""
    from app.rag.rerank import rerank_scores

    candidates: list[tuple[str, int]] = []
    seen: set[str] = set()
    for n, hit in enumerate(hits[:3], start=1):
        for sent in split_sentences(hit.text):
            if sent[0].islower():  # a fragment cut by the chunk window, not a full sentence
                continue
            if sent not in seen:  # overlapping windows repeat sentences
                seen.add(sent)
                candidates.append((sent, n))
    if not candidates:
        return {"answerable": False, "sentences": []}
    scores = rerank_scores(question, [c[0] for c in candidates])
    if scores is None:  # no reranker: lexical overlap
        q = set(tokenize(question))
        scores = [len(q & set(tokenize(c[0]))) / max(1, len(q)) for c in candidates]
        margin = 0.1
    else:
        margin = EXTRACT_MARGIN
    ranked = sorted(zip(scores, candidates), key=lambda x: -x[0])
    best = ranked[0][0]
    chosen = [c for sc, c in ranked[:EXTRACT_MAX_SENTENCES] if sc >= best - margin]
    # Keep document order so the answer reads naturally.
    chosen.sort(key=lambda c: candidates.index(c))
    return {"answerable": True, "sentences": [{"text": t, "citations": [n]} for t, n in chosen]}


def verify(sentences: list[Sentence], hits: list[Hit]) -> float:
    """Mark unsupported sentences; return the mean support score."""
    embedder = load_embedder()
    scores = []
    for s in sentences:
        valid = [c for c in s.citations if 1 <= c <= len(hits)]
        if len(valid) != len(s.citations):
            s.issues.append("cites a passage that was not provided")
        s.citations = valid
        if not valid:
            s.supported = False
            s.issues.append("no supporting citation")
            scores.append(0.0)
            continue
        cited_text = " ".join(hits[c - 1].text for c in valid)
        missing = _numbers(s.text) - _numbers(cited_text)
        if missing:
            s.supported = False
            s.issues.append("numbers not found in cited passages: " + ", ".join(sorted(missing)))
        if embedder is not None:
            sv = embedder.passages([s.text])[0]
            passage_sents = split_sentences(cited_text) or [cited_text]
            sim = float(np.max(embedder.passages(passage_sents) @ sv))
        else:
            words = set(tokenize(s.text))
            sim = len(words & set(tokenize(cited_text))) / max(1, len(words))
        if sim < 0.6:
            s.supported = False
            s.issues.append(f"weak semantic support ({sim:.2f})")
        scores.append(sim if s.supported else min(sim, 0.4))
    return float(np.mean(scores)) if scores else 0.0


def answer_question(
    db: Session,
    question: str,
    *,
    actor: str = "system",
    role: str = "system",
    llm: LLMGateway | None = None,
    k: int | None = None,
    method: str = "hybrid",
    min_score: float | None = None,
    persist: bool = True,
    doc_filter: list[str] | None = None,
) -> Answer:
    settings = get_settings()
    llm = llm or LLMGateway()
    started = time.time()
    hits = search(db, question, k=k or settings.retrieval_top_k, method=method, doc_filter=doc_filter)
    threshold = settings.min_answer_score if min_score is None else min_score
    top = max((h.relevance for h in hits), default=-99.0)
    retrieval = [h.citation(n) | {"text": h.text[:240]} for n, h in enumerate(hits, start=1)]

    refused, sentences, support = False, [], 0.0
    if not hits or top < threshold:
        refused = True
    else:
        passages = "\n\n".join(
            f'<passage n="{n}" document="{h.document_title}" section="{h.section}"'
            + (f' page="{h.page}"' if h.page else "") + f">\n{h.text}\n</passage>"
            for n, h in enumerate(hits, start=1)
        )
        try:
            result = llm.run(
                task="rag.answer",
                system=SYSTEM.format(company=settings.company_name),
                prompt=f"<passages>\n{passages}\n</passages>\n\nQuestion: {question}",
                schema=SCHEMA,
                effort="low",
                mock=lambda: extractive_answer(question, hits),
                db=db if persist else None,
                actor=actor,
                role=role,
            )
        except LLMError:
            result = extractive_answer(question, hits)  # degrade, don't fail
        if not result.get("answerable") or not result.get("sentences"):
            refused = True
        else:
            sentences = [Sentence(s["text"].strip(), list(s.get("citations", []))) for s in result["sentences"]]
            support = verify(sentences, hits)

    if refused:
        text, citations, grounded = REFUSAL, [], True
    else:
        used = sorted({c for s in sentences for c in s.citations})
        renumber = {old: new for new, old in enumerate(used, start=1)}
        for s in sentences:
            s.citations = [renumber[c] for c in s.citations]
        citations = [hits[old - 1].citation(renumber[old]) for old in used]
        text = " ".join(f"{s.text} " + "".join(f"[{c}]" for c in s.citations) for s in sentences)
        grounded = all(s.supported for s in sentences)

    ans = Answer(question, text.strip(), sentences, citations, refused, grounded, support, llm.mode,
                 int((time.time() - started) * 1000), retrieval)
    if persist:
        rec = AnswerRecord(question=question, answer=ans.answer, citations=citations, grounded=grounded,
                           support_score=support, refused=refused, provider=llm.mode,
                           latency_ms=ans.latency_ms, asked_by=actor)
        db.add(rec)
        db.commit()
        ans.id = rec.id
    return ans
