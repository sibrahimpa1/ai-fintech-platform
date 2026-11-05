"""Local sentence embeddings (CPU, ONNX via fastembed; no API key).

`BAAI/bge-small-en-v1.5` gives 384-dim vectors and is downloaded once into
`model_cache_dir`. Queries use the model's query instruction, passages do not, which is how
BGE models were trained. If the model cannot load (offline first run), `load_embedder`
returns None and retrieval falls back to BM25 only, so the API still starts.
"""

from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path

import numpy as np

from app.config import get_settings

log = logging.getLogger(__name__)


class Embedder:
    dim = 384

    def __init__(self, model_name: str, cache_dir: Path):
        from fastembed import TextEmbedding

        self.model_name = model_name
        self._model = TextEmbedding(model_name, cache_dir=str(cache_dir))

    @staticmethod
    def _norm(vectors) -> np.ndarray:
        arr = np.asarray(list(vectors), dtype=np.float32)
        if arr.size == 0:
            return np.zeros((0, Embedder.dim), dtype=np.float32)
        return arr / np.linalg.norm(arr, axis=1, keepdims=True)

    def passages(self, texts: list[str]) -> np.ndarray:
        return self._norm(self._model.passage_embed(texts)) if texts else self._norm([])

    def query(self, text: str) -> np.ndarray:
        return self._norm(self._model.query_embed([text]))[0]


@lru_cache(maxsize=2)
def _load(model_name: str, cache_dir: str) -> Embedder | None:
    try:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        return Embedder(model_name, Path(cache_dir))
    except Exception as exc:  # network, disk or ONNX runtime problems
        log.warning("Embedding model unavailable, falling back to BM25 only: %s", exc)
        return None


def load_embedder() -> Embedder | None:
    s = get_settings()
    return _load(s.embedding_model, str(s.model_cache_dir))
