"""Documents, grounded Q&A, and the review log of past answers."""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import AnswerRecord, Chunk, Document
from app.rag.answer import answer_question
from app.rag.ingest import DocumentExists, UnreadableDocument, ingest_bytes
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api", tags=["documents"])


def _doc(d: Document, chunks: int | None = None) -> dict:
    return {"id": d.id, "title": d.title, "doc_type": d.doc_type, "owner": d.owner, "version": d.version,
            "effective_date": d.effective_date, "source_type": d.source_type, "filename": d.filename,
            "sha256": d.sha256, "pages": d.pages, "classification": d.classification, "uploaded_by": d.uploaded_by,
            "created_at": d.created_at, "chunks": chunks}


@router.get("/documents")
def list_documents(db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    docs = db.execute(select(Document).order_by(Document.doc_type, Document.title)).scalars().all()
    counts = dict(db.execute(select(Chunk.document_id, func.count()).group_by(Chunk.document_id)).all())
    return [_doc(d, counts.get(d.id, 0)) for d in docs]


@router.get("/documents/{doc_id}")
def get_document(doc_id: str, db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    d = db.get(Document, doc_id)
    if d is None:
        raise HTTPException(404, "document not found")
    return _doc(d, len(d.chunks)) | {
        "sections": [{"id": c.id, "section": c.section, "page": c.page, "text": c.text} for c in d.chunks]}


@router.get("/chunks/{chunk_id:path}")
def get_chunk(chunk_id: str, db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    c = db.get(Chunk, chunk_id)
    if c is None:
        raise HTTPException(404, "passage not found")
    return {"id": c.id, "document_id": c.document_id, "document_title": c.document.title, "section": c.section,
            "page": c.page, "text": c.text}


@router.post("/documents", status_code=201)
def upload_document(request: Request, file: UploadFile = File(...), replace: bool = False,
                    db: Session = Depends(get_db), user: Principal = Depends(require("documents:write"))):
    """Parsing and embedding are CPU work, so this runs in the thread pool, not the event loop."""
    limit = get_settings().max_upload_bytes
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, f"file larger than {limit // 1024 // 1024} MB")
    try:
        doc, previous = ingest_bytes(db, file.filename or "upload.md", data, user.email, replace=replace)
    except DocumentExists as exc:
        raise HTTPException(409, str(exc)) from exc
    except UnreadableDocument as exc:
        raise HTTPException(422, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(415, str(exc)) from exc
    audit.record(db, actor=user.email, role=user.role, action="document.uploaded", resource_type="document",
                 resource_id=doc.id, ip=client_ip(request),
                 details={"filename": doc.filename, "sha256": doc.sha256, "bytes": len(data),
                          "replaced_sha256": previous})
    return _doc(doc, len(doc.chunks))


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=1000)
    document_ids: list[str] | None = Field(default=None, max_length=50)


@router.post("/ask")
def ask(body: AskIn, request: Request, db: Session = Depends(get_db),
        user: Principal = Depends(require("assistant:ask"))):
    ans = answer_question(db, body.question, actor=user.email, role=user.role, doc_filter=body.document_ids)
    audit.record(db, actor=user.email, role=user.role, action="assistant.answer", resource_type="answer",
                 resource_id=ans.id, ip=client_ip(request),
                 details={"refused": ans.refused, "grounded": ans.grounded, "citations": len(ans.citations),
                          "provider": ans.provider})
    return ans.to_dict()


@router.get("/answers")
def answers(limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    rows = db.execute(select(AnswerRecord).order_by(AnswerRecord.created_at.desc()).limit(limit)).scalars()
    return [{"id": a.id, "question": a.question, "answer": a.answer, "citations": a.citations, "grounded": a.grounded,
             "support_score": a.support_score, "refused": a.refused, "provider": a.provider,
             "latency_ms": a.latency_ms, "asked_by": a.asked_by, "created_at": a.created_at} for a in rows]
