"""Document ingestion: parse, chunk, embed, index.

- Markdown documents carry YAML front matter (id, title, doc_type, owner, version,
  effective_date) and are split on their `##`/`###` headings, so a citation points to a
  named section.
- PDFs are split per page (pypdf text extraction), so a citation points to a page number.
  Metadata comes from the PDF's document info (title, subject = doc type, keywords).
- Markdown tables are rewritten as "column: value" sentences. Tables are where policy
  thresholds and fees live, and a row like "Tier A | 760+ | 7.99%" is meaningless to both
  an embedding model and a reader once it is cut out of its table.
- Long sections are windowed (~170 words, 40-word overlap). Each chunk is embedded with a
  "document > section" header so a passage about "approval limits" still knows it belongs
  to the vendor payments policy.
"""

from __future__ import annotations

import hashlib
import io
import re
from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Chunk, Document
from app.rag.embeddings import load_embedder

MAX_PDF_PAGES = 300
MAX_TEXT_CHARS = 2_000_000
MAX_WORDS = 170
OVERLAP = 40


class UnreadableDocument(ValueError):
    """The file has the right type but cannot be indexed."""


class DocumentExists(ValueError):
    """An upload would silently replace a document already in the library."""


@dataclass
class ParsedDoc:
    id: str
    title: str
    doc_type: str
    owner: str | None
    version: str | None
    effective_date: str | None
    source_type: str
    sections: list[tuple[str, int | None, str]]  # (section title, page, text)
    pages: int


def _front_matter(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    _, fm, body = text.split("---", 2)
    meta = {}
    for line in fm.strip().splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            meta[key.strip()] = value.split("#")[0].strip().strip('"')
    return meta, body


def _tables_to_sentences(text: str) -> str:
    out, header = [], None
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("|") and stripped.endswith("|"):
            cells = [c.strip().strip("*") for c in stripped.strip("|").split("|")]
            if all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
                continue
            if header is None:
                header = cells
                continue
            pairs = [f"{h}: {c}" for h, c in zip(header, cells) if c and h]
            if pairs:
                first = cells[0]
                rest = "; ".join(pairs[1:])
                out.append(f"{first} - {rest}." if rest else f"{first}.")
        else:
            header = None
            out.append(line)
    return "\n".join(out)


def _clean(text: str) -> str:
    text = _tables_to_sentences(text)
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"^\s*[-*]\s+", "", text, flags=re.M)
    text = re.sub(r"\n{2,}", "\n\n", text)
    return text.strip()


def parse_markdown(path: Path, raw: str | None = None) -> ParsedDoc:
    raw = raw if raw is not None else path.read_text(encoding="utf-8")
    meta, body = _front_matter(raw)
    title = meta.get("title") or path.stem.replace("-", " ").title()
    sections: list[tuple[str, int | None, str]] = []
    current, buf = "Overview", []
    for line in body.splitlines():
        m = re.match(r"^(#{1,3})\s+(.*)", line)
        if m:
            if buf and "".join(buf).strip():
                sections.append((current, None, _clean("\n".join(buf))))
            level, heading = len(m.group(1)), m.group(2).strip()
            if level == 1:
                title = meta.get("title") or heading
                current = "Overview"
            else:
                current = heading
            buf = []
        else:
            buf.append(line)
    if buf and "".join(buf).strip():
        sections.append((current, None, _clean("\n".join(buf))))
    return ParsedDoc(
        id=meta.get("id") or path.stem,
        title=title,
        doc_type=meta.get("doc_type", "policy"),
        owner=meta.get("owner"),
        version=meta.get("version"),
        effective_date=meta.get("effective_date"),
        source_type="md",
        sections=sections,
        pages=1,
    )


def parse_pdf(path: Path, data: bytes | None = None) -> ParsedDoc:
    reader = PdfReader(io.BytesIO(data) if data is not None else str(path))
    info = reader.metadata or {}
    keywords = dict(kv.split(":", 1) for kv in (info.get("/Keywords") or "").split() if ":" in kv)
    page_lines = []
    for page in reader.pages:
        text = page.extract_text() or ""
        page_lines.append([ln.strip() for ln in text.splitlines() if ln.strip()])
    # Running headers/footers repeat on most pages; drop them so they are not indexed.
    counts: dict[str, int] = {}
    for lines in page_lines:
        for ln in set(lines):
            counts[ln] = counts.get(ln, 0) + 1
    repeated = {ln for ln, c in counts.items() if len(page_lines) > 2 and c >= len(page_lines) * 0.6}
    heading_re = re.compile(r"^(\d+(\.\d+)*\.?)\s+[A-Z][^.:;]{2,70}$")
    sections: list[tuple[str, int | None, str]] = []
    current = "Overview"
    for i, lines in enumerate(page_lines, start=1):
        buf: list[str] = []
        for ln in lines:
            if ln in repeated or re.fullmatch(r"Page \d+", ln):
                continue
            if heading_re.match(ln):
                if buf:
                    sections.append((current, i, _clean(" ".join(buf))))
                current, buf = ln, []
            else:
                buf.append(ln)  # PDF lines are hard-wrapped: rejoin them into running text
        if buf:
            sections.append((current, i, _clean(" ".join(buf))))
    return ParsedDoc(
        id=keywords.get("id") or path.stem,
        title=info.get("/Title") or path.stem,
        doc_type=info.get("/Subject") or "report",
        owner=info.get("/Author"),
        version=keywords.get("version"),
        effective_date=keywords.get("effective"),
        source_type="pdf",
        sections=sections,
        pages=len(reader.pages),
    )


def _windows(text: str) -> list[str]:
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks, current = [], []
    for para in paragraphs:
        words = para.split()
        if len(current) + len(words) <= MAX_WORDS:
            current += words
            continue
        if current:
            chunks.append(" ".join(current))
            current = current[-OVERLAP:] if len(words) < MAX_WORDS else []
        while len(words) > MAX_WORDS:
            chunks.append(" ".join(current + words[: MAX_WORDS - len(current)]))
            words = words[MAX_WORDS - len(current) - OVERLAP:]
            current = []
        current += words
    if current:
        chunks.append(" ".join(current))
    return chunks


def store(db: Session, parsed: ParsedDoc, filename: str, sha256: str, uploaded_by: str = "system",
          classification: str = "Internal") -> Document:
    existing = db.get(Document, parsed.id)
    if existing:
        db.delete(existing)
        db.flush()
    doc = Document(
        id=parsed.id, title=parsed.title, doc_type=parsed.doc_type, owner=parsed.owner,
        version=parsed.version, effective_date=parsed.effective_date, source_type=parsed.source_type,
        filename=filename, sha256=sha256, pages=parsed.pages, classification=classification,
        uploaded_by=uploaded_by,
    )
    db.add(doc)
    pieces: list[tuple[str, int | None, str]] = []
    for section, page, text in parsed.sections:
        for window in _windows(text):
            pieces.append((section, page, window))
    embedder = load_embedder()
    headers = [f"{parsed.title} > {s}\n{t}" for s, _, t in pieces]
    vectors = embedder.passages(headers) if embedder else [None] * len(pieces)
    for i, ((section, page, text), vec) in enumerate(zip(pieces, vectors)):
        db.add(Chunk(id=f"{parsed.id}#{i}", document_id=parsed.id, ord=i, section=section, page=page,
                     text=text, embedding=None if vec is None else vec.tolist()))
    db.commit()
    from app.rag.retriever import invalidate

    invalidate()
    return doc


def ingest_file(db: Session, path: Path, uploaded_by: str = "system") -> Document:
    data = path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    parsed = parse_pdf(path, data) if path.suffix.lower() == ".pdf" else parse_markdown(path, data.decode())
    return store(db, parsed, path.name, sha, uploaded_by)


def _check_pdf(data: bytes) -> None:
    if not data[:1024].lstrip().startswith(b"%PDF-"):
        raise UnreadableDocument("This is not a PDF file")
    try:
        reader = PdfReader(io.BytesIO(data))
        encrypted, pages = reader.is_encrypted, 0 if reader.is_encrypted else len(reader.pages)
    except Exception as exc:  # pypdf raises many types on malformed input
        raise UnreadableDocument("The PDF could not be read") from exc
    if encrypted:
        raise UnreadableDocument("The PDF is password protected")
    if pages > MAX_PDF_PAGES:
        raise UnreadableDocument(f"The PDF has {pages} pages; the limit is {MAX_PDF_PAGES}")


def ingest_bytes(db: Session, filename: str, data: bytes, uploaded_by: str,
                 replace: bool = False) -> tuple[Document, str | None]:
    """Index an uploaded file. Returns the document and the hash of the one it replaced.

    The id can come from the file's own metadata, so a file could claim to be the credit
    policy. Replacing a document that workflows cite has to be asked for explicitly."""
    sha = hashlib.sha256(data).hexdigest()
    path = Path(Path(filename.replace("\\", "/")).name[:200])
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        _check_pdf(data)
        try:
            parsed = parse_pdf(path, data)
        except Exception as exc:
            raise UnreadableDocument("The PDF could not be read") from exc
    elif suffix in (".md", ".txt", ".markdown"):
        if b"\x00" in data:
            raise UnreadableDocument("The file is not text")
        try:
            parsed = parse_markdown(path, data.decode("utf-8-sig"))
        except ValueError as exc:  # includes UnicodeDecodeError
            raise UnreadableDocument("The file is not UTF-8 text with well-formed front matter") from exc
    else:
        raise ValueError("Only PDF, Markdown and text files are supported")
    chars = sum(len(t) for _, _, t in parsed.sections)
    if not chars:
        raise UnreadableDocument("No text found in the file")
    if chars > MAX_TEXT_CHARS:
        raise UnreadableDocument("The file contains too much text to index")
    parsed.id = re.sub(r"[^a-z0-9-]+", "-", parsed.id.lower()).strip("-")[:60] or sha[:12]
    parsed.title = parsed.title[:300]
    existing = db.get(Document, parsed.id)
    if existing is not None and existing.sha256 != sha and not replace:
        raise DocumentExists(f"{existing.title} is already in the library under this id")
    previous = existing.sha256 if existing is not None else None
    return store(db, parsed, path.name, sha, uploaded_by, classification="Confidential"), previous


def corpus_files() -> list[Path]:
    """The demo corpus: Markdown policies plus PDFs (the PDF wins if both exist for an id)."""
    corpus = get_settings().corpus_dir
    pdfs = {p.stem: p for p in sorted(corpus.glob("*.pdf"))}
    mds = [p for p in sorted(corpus.glob("*.md")) if p.stem not in pdfs]
    return mds + list(pdfs.values())


def ingest_corpus(db: Session) -> int:
    files = corpus_files()
    for path in files:
        ingest_file(db, path)
    return len(files)
