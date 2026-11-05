# syntax=docker/dockerfile:1.7
# Stage 1: build the React dashboard
FROM node:22-alpine AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: FastAPI service that also serves the dashboard
FROM python:3.12-slim AS app
COPY --from=ghcr.io/astral-sh/uv:0.12.19 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev
COPY backend/ ./
# Bake the ML artifacts into the image so containers start offline and the root
# filesystem can be read-only: embedding model, reranker, and the trained fraud model.
RUN .venv/bin/python -c "from app.rag.embeddings import load_embedder; from app.rag.rerank import load_reranker; \
assert load_embedder() and load_reranker()" \
 && .venv/bin/python -m app.fraud.model > /dev/null \
 && rm -f data/*.db data/.dev-keys.json
COPY --from=web /app/frontend/dist /app/frontend/dist
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin ledgerline \
 && mkdir -p /var/lib/ledgerline && chown 10001:10001 /var/lib/ledgerline
USER 10001:10001
ENV PATH="/app/backend/.venv/bin:$PATH" HF_HUB_OFFLINE=1 DEV_KEYS_FILE=/var/lib/ledgerline/dev-keys.json
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
