"""FastAPI application: API routes, security middleware, and the built dashboard."""

from __future__ import annotations

import logging
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.api import (
    audit,
    auth,
    authority,
    cases,
    copilot,
    documents,
    fraud,
    fraud_policy,
    metrics,
    networks,
    workflows,
)
from app.bank.service import NotFound
from app.config import get_settings
from app.db import SessionLocal, get_engine, init_db
from app.workflows import engine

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
    recovery = engine.RecoveryLoop()
    recovery.start()
    app.state.ready = True
    yield
    app.state.ready = False
    recovery.stop()


# The interactive docs load their scripts from a CDN, so they cannot live under this app's CSP.
_docs = not get_settings().is_production
app = FastAPI(title="Ledgerline", version="0.2.0", lifespan=lifespan, redoc_url=None,
              docs_url="/api/docs" if _docs else None, openapi_url="/api/openapi.json" if _docs else None)


class BodyLimit:
    """Reject oversized requests while they stream in, whatever Content-Length says."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        settings = get_settings()
        limit = settings.max_body_bytes
        if scope["path"] == "/api/documents":
            limit = settings.max_upload_bytes + 64 * 1024  # room for the multipart envelope
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            return await JSONResponse({"detail": "request body too large"}, 413)(scope, receive, send)
        seen = 0

        async def limited():
            nonlocal seen
            message = await receive()
            seen += len(message.get("body", b""))
            if seen > limit:
                raise HTTPException(413, "request body too large")
            return message

        await self.app(scope, limited, send)


app.add_middleware(BodyLimit)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in get_settings().cors_origins.split(",") if o.strip()],
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    request_id = uuid.uuid4().hex[:12]
    request.state.request_id = request_id
    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"  # never cache financial data
    if not request.url.path.startswith("/api/docs"):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
            "font-src 'self' data:; connect-src 'self'; object-src 'none'; form-action 'self'; "
            "frame-ancestors 'none'; base-uri 'self'")
    if get_settings().is_production:
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    return response


@app.exception_handler(NotFound)
async def not_found(request: Request, exc: NotFound):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(Exception)
async def internal_error(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", "-")
    log.error("request %s failed: %s %s", request_id, request.method, request.url.path, exc_info=exc)
    return JSONResponse({"detail": f"Something went wrong. Reference {request_id}."}, status_code=500,
                        headers={"X-Request-ID": request_id})


@app.get("/api/ready")
def ready():
    """Can this instance serve traffic: started, database reachable, checkpoint store reachable."""
    try:
        if not getattr(app.state, "ready", False):
            raise RuntimeError("starting or stopping")
        with get_engine().connect() as conn:
            conn.execute(text("SELECT 1"))
        engine.checkpointer().get_tuple({"configurable": {"thread_id": "readiness-probe"}})
    except Exception:
        log.warning("not ready", exc_info=True)
        return JSONResponse({"status": "unavailable"}, status_code=503)
    return {"status": "ready"}


@app.get("/api/health")
def health():
    """Liveness: the process answers. Restarting it would not fix a database outage."""
    s = get_settings()
    return {"status": "ok", "llm_provider": s.llm_mode, "model": s.anthropic_model if s.llm_mode == "anthropic" else None,
            "database": "postgres" if s.is_postgres else "sqlite", "auth_provider": s.auth_provider}


for module in (auth, cases, workflows, networks, fraud, fraud_policy, authority, documents, copilot, metrics, audit):
    app.include_router(module.router)

if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "not found")
        file = FRONTEND_DIST / path
        if path and file.is_file() and FRONTEND_DIST in file.resolve().parents:
            return FileResponse(file)
        return FileResponse(FRONTEND_DIST / "index.html")
