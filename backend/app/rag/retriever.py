"""Hybrid retrieval: dense vectors + BM25, fused with weighted reciprocal rank fusion.

Dense search runs in pgvector (HNSW cosine index) on Postgres and in NumPy on SQLite. BM25
runs over an in-memory index rebuilt whenever documents change. The methods are
complementary on financial text: embeddings handle paraphrase ("how much can someone owe
relative to income" -> DTI), BM25 handles exact tokens embeddings blur ("$25", "Tier B",
"CTR"). The eval harness measures each method separately and fused.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass

import numpy as np
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import Chunk, Document
from app.rag.bm25 import BM25
from app.rag.embeddings import load_embedder

RRF_K = 60


@dataclass
class Hit:
    chunk_id: str
    document_id: str
    document_title: str
    section: str
    page: int | None
    text: str
    score: float  # fused score used for ranking
    dense: float  # cosine similarity (0 if no embedder)
    bm25: float
    rerank: float | None = None  # cross-encoder relevance logit

    @property
    def relevance(self) -> float:
        """Score used by the abstain gate: reranker logit, else cosine similarity."""
        return self.rerank if self.rerank is not None else self.dense

    def citation(self, n: int) -> dict:
        return {
            "n": n,
            "chunk_id": self.chunk_id,
            "document_id": self.document_id,
            "document_title": self.document_title,
            "section": self.section,
            "page": self.page,
            "text": self.text,
            "score": round(self.relevance, 3),
        }


class _Index:
    def __init__(self, rows: list[tuple[Chunk, str]]):
        self.rows = rows
        self.bm25 = BM25([f"{title} {c.section} {c.text}" for c, title in rows])
        vecs = [c.embedding for c, _ in rows]
        self.matrix = (np.array(vecs, dtype=np.float32)
                       if rows and all(v is not None for v in vecs) else None)


_index: _Index | None = None
_lock = threading.Lock()
version = 0  # bumped whenever documents change; lets callers cache search results safely


def invalidate() -> None:
    global _index, version
    with _lock:
        _index = None
        version += 1


def _get_index(db: Session) -> _Index:
    global _index
    with _lock:
        if _index is None:
            rows = db.execute(
                select(Chunk, Document.title).join(Document).order_by(Chunk.document_id, Chunk.ord)
            ).all()
            _index = _Index([(c, t) for c, t in rows])
        return _index


def _dense_scores(db: Session, index: _Index, qvec: np.ndarray, k: int) -> dict[int, float]:
    """Cosine similarity for the top-k chunks, keyed by position in the index."""
    if db.get_bind().dialect.name == "postgresql":
        pos = {c.id: i for i, (c, _) in enumerate(index.rows)}
        # `<=>` is pgvector's cosine distance; ORDER BY it uses the HNSW index.
        literal = "[" + ",".join(f"{x:.6f}" for x in qvec.tolist()) + "]"
        rows = db.execute(
            text("SELECT id, embedding <=> CAST(:q AS vector) AS d FROM chunks ORDER BY d LIMIT :k"),
            {"q": literal, "k": k},
        ).all()
        return {pos[cid]: 1 - float(d) for cid, d in rows if cid in pos}
    sims = index.matrix @ qvec
    top = np.argsort(-sims)[:k]
    return {int(i): float(sims[i]) for i in top}


def search(db: Session, query: str, k: int = 5, method: str = "hybrid", dense_weight: float = 1.0,
           bm25_weight: float = 0.6, doc_filter: list[str] | None = None, rerank: bool = True,
           rerank_pool: int = 20) -> list[Hit]:
    index = _get_index(db)
    if not index.rows:
        return []
    n = len(index.rows)
    pool = min(n, max(30, k * 6))
    embedder = load_embedder() if index.matrix is not None else None
    if embedder is None and method in ("hybrid", "dense"):
        method = "bm25"  # graceful degradation

    dense: dict[int, float] = {}
    if method in ("hybrid", "dense"):
        dense = _dense_scores(db, index, embedder.query(query), pool)
    bm = np.array(index.bm25.scores(query))
    bm_top = {int(i): float(bm[i]) for i in np.argsort(-bm)[:pool] if bm[i] > 0}

    fused: dict[int, float] = {}
    if method in ("hybrid", "dense"):
        for rank, i in enumerate(sorted(dense, key=lambda i: -dense[i])):
            fused[i] = fused.get(i, 0) + dense_weight / (RRF_K + rank + 1)
    if method in ("hybrid", "bm25"):
        for rank, i in enumerate(sorted(bm_top, key=lambda i: -bm_top[i])):
            fused[i] = fused.get(i, 0) + bm25_weight / (RRF_K + rank + 1)

    # Every hit gets a dense similarity (needed for the abstain gate), even BM25-only ones.
    if embedder is not None and method != "bm25":
        missing = [i for i in fused if i not in dense]
        if missing:
            qv = embedder.query(query)
            for i in missing:
                dense[i] = float(np.dot(index.matrix[i], qv))

    order = sorted(fused, key=lambda i: -fused[i])
    limit = max(k, rerank_pool) if rerank else k
    hits = []
    for i in order:
        chunk, title = index.rows[i]
        if doc_filter and chunk.document_id not in doc_filter:
            continue
        hits.append(Hit(chunk.id, chunk.document_id, title, chunk.section, chunk.page, chunk.text,
                        fused[i], dense.get(i, 0.0), float(bm[i])))
        if len(hits) >= limit:
            break
    if rerank and hits:
        from app.rag.rerank import rerank_scores

        scores = rerank_scores(query, [f"{h.section}. {h.text}" for h in hits])
        if scores is not None:
            for h, sc in zip(hits, scores):
                h.rerank = sc
            hits.sort(key=lambda h: -(h.rerank or 0))
    return hits[:k]


def as_langchain_retriever(db_factory, k: int = 5):
    """Expose the hybrid search as a LangChain retriever (used by the copilot agent's tool)."""
    from langchain_core.callbacks import CallbackManagerForRetrieverRun
    from langchain_core.documents import Document as LCDocument
    from langchain_core.retrievers import BaseRetriever

    class HybridRetriever(BaseRetriever):
        def _get_relevant_documents(self, query: str, *, run_manager: CallbackManagerForRetrieverRun):
            with db_factory() as db:
                return [
                    LCDocument(page_content=h.text, metadata=h.citation(n))
                    for n, h in enumerate(search(db, query, k=k), start=1)
                ]

    return HybridRetriever()
