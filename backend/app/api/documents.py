"""Documents, grounded Q&A, and the review log of past answers."""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AnswerRecord, Chunk, Document
from app.rag.answer import answer_question
from app.rag.ingest import ingest_bytes
from app.security import audit
from app.security.auth import Principal, client_ip, require

router = APIRouter(prefix="/api", tags=["documents"])
MAX_UPLOAD = 10 * 1024 * 1024


def _doc(d: Document, chunks: int | None = None) -> dict:
    return {"id": d.id, "title": d.title, "doc_type": d.doc_type, "owner": d.owner, "version": d.version,
            "effective_date": d.effective_date, "source_type": d.source_type, "filename": d.filename,
            "sha256": d.sha256, "pages": d.pages, "classification": d.classification, "uploaded_by": d.uploaded_by,
            "created_at": d.created_at, "chunks": chunks}


@router.get("/documents")
def list_documents(db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    docs = db.execute(select(Document).order_by(Document.doc_type, Document.title)).scalars().all()
    counts = {d.id: len(d.chunks) for d in docs}
    return [_doc(d, counts[d.id]) for d in docs]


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
async def upload_document(request: Request, file: UploadFile = File(...), db: Session = Depends(get_db),
                          user: Principal = Depends(require("documents:write"))):
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "file larger than 10 MB")
    try:
        doc = ingest_bytes(db, file.filename or "upload.md", data, user.email)
    except ValueError as exc:
        raise HTTPException(415, str(exc)) from exc
    audit.record(db, actor=user.email, role=user.role, action="document.uploaded", resource_type="document",
                 resource_id=doc.id, ip=client_ip(request),
                 details={"filename": file.filename, "sha256": doc.sha256, "bytes": len(data)})
    return _doc(doc, len(doc.chunks))


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=1000)
    document_ids: list[str] | None = None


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
def answers(limit: int = 50, db: Session = Depends(get_db), user: Principal = Depends(require("documents:read"))):
    rows = db.execute(select(AnswerRecord).order_by(AnswerRecord.created_at.desc()).limit(min(limit, 200))).scalars()
    return [{"id": a.id, "question": a.question, "answer": a.answer, "citations": a.citations, "grounded": a.grounded,
             "support_score": a.support_score, "refused": a.refused, "provider": a.provider,
             "latency_ms": a.latency_ms, "asked_by": a.asked_by, "created_at": a.created_at} for a in rows]
