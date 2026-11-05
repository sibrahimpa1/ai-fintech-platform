"""FastAPI application: API routes, security middleware, and the built dashboard."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api import audit, auth, copilot, documents, fraud, metrics, workflows
from app.config import get_settings
from app.db import SessionLocal, init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("ledgerline")

FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    if settings.is_production:
        from app.security.secrets import get_key

        get_key("jwt_secret") if settings.auth_provider == "local" else None
        get_key("field_encryption_key")  # fail fast if secrets are missing
    init_db()
    from app.fraud.model import load
    from app.rag.embeddings import load_embedder
    from app.rag.rerank import load_reranker

    load()  # trains on first start if no model artifact is present
    load_embedder()
    load_reranker()
    if settings.seed_demo_data:
        from app.bank.seed import seed_all

        with SessionLocal() as db:
            seed_all(db)
    log.info("Ledgerline ready (LLM provider: %s, database: %s)", settings.llm_mode,
             "postgres" if settings.is_postgres else "sqlite")
    yield


app = FastAPI(title="Ledgerline AI FinTech Platform", version="0.1.0", lifespan=lifespan,
              docs_url="/api/docs", openapi_url="/api/openapi.json")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in get_settings().cors_origins.split(",") if o.strip()],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"  # never cache financial data
    if not request.url.path.startswith("/api/docs"):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
            "font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'")
    if get_settings().is_production:
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    return response


@app.exception_handler(KeyError)
async def not_found(request: Request, exc: KeyError):
    return JSONResponse({"detail": str(exc).strip("'")}, status_code=404)


@app.get("/api/health")
def health():
    s = get_settings()
    return {"status": "ok", "llm_provider": s.llm_mode, "model": s.anthropic_model if s.llm_mode == "anthropic" else None,
            "database": "postgres" if s.is_postgres else "sqlite", "auth_provider": s.auth_provider}


for module in (auth, documents, workflows, fraud, audit, metrics, copilot):
    app.include_router(module.router)

if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        file = FRONTEND_DIST / path
        if path and file.is_file() and FRONTEND_DIST in file.resolve().parents:
            return FileResponse(file)
        return FileResponse(FRONTEND_DIST / "index.html")
