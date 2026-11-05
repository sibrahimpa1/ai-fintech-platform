"""Cross-encoder reranking (ms-marco MiniLM, ONNX on CPU).

A bi-encoder (the embedding model) compares a question and a passage that were encoded
separately; a cross-encoder reads them together, so it is much better at deciding whether
a passage actually answers the question. It is too slow to run over the whole corpus, so
it reorders the top ~20 hybrid candidates. Its score also drives the abstain gate: the
gap between "relevant" and "not covered" is far wider than with cosine similarity.
"""

from __future__ import annotations

import logging
from functools import lru_cache

from app.config import get_settings

log = logging.getLogger(__name__)
MODEL = "Xenova/ms-marco-MiniLM-L-6-v2"


@lru_cache(maxsize=1)
def load_reranker():
    try:
        from fastembed.rerank.cross_encoder import TextCrossEncoder

        return TextCrossEncoder(MODEL, cache_dir=str(get_settings().model_cache_dir))
    except Exception as exc:
        log.warning("Reranker unavailable, ranking by fused score only: %s", exc)
        return None


def rerank_scores(query: str, texts: list[str]) -> list[float] | None:
    model = load_reranker()
    if model is None or not texts:
        return None
    return [float(s) for s in model.rerank(query, texts)]
