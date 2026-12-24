"""Regression tests for security problems found in review. Each one failed before its fix."""

import io
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.api import auth as auth_api
from app.config import get_settings
from app.db import Base
from app.models import AuditEvent, Document, PlatformMeta, User
from app.security import audit
from app.security.auth import client_ip


@pytest.fixture
def chain(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path}/audit.db")
    Base.metadata.create_all(engine, tables=[AuditEvent.__table__, PlatformMeta.__table__])
    db = sessionmaker(bind=engine)()
    for i in range(6):
        audit.record(db, actor="a@x", role="analyst", action="test.event", resource_type="t", resource_id=str(i),
                     ip="10.0.0.1")
    assert audit.verify_chain(db)["valid"]
    yield db
    db.close()


def test_cutting_off_the_newest_events_is_detected(chain):
    chain.execute(text("DELETE FROM audit_events WHERE seq > 4"))
    chain.commit()
    result = audit.verify_chain(chain)
    assert not result["valid"] and "2 newest events are missing" in result["problem"]


def test_changing_the_ip_is_detected(chain):
    chain.execute(text("UPDATE audit_events SET ip = '10.9.9.9' WHERE seq = 2"))
    chain.commit()
    assert audit.verify_chain(chain)["broken_at"] == 2


def test_recomputing_the_whole_chain_is_detected(chain):
    """Someone with write access to the database can redo every hash, but not the signature."""
    prev = audit.GENESIS
    for e in chain.query(AuditEvent).order_by(AuditEvent.seq):
        e.actor, e.prev_hash = "someone-else@x", prev
        e.hash = audit._hash(prev, audit._canonical(e.seq, e.ts.replace(tzinfo=audit.timezone.utc), e.actor, e.role,
                                                    e.action, e.resource_type, e.resource_id, e.outcome, e.details,
                                                    e.ip, e.v))
        prev = e.hash
    chain.commit()
    result = audit.verify_chain(chain)
    assert not result["valid"] and "anchor" in result["problem"]


def test_removing_the_anchor_is_detected_even_after_new_events(chain):
    chain.execute(text("DELETE FROM platform_meta"))
    chain.commit()
    audit.record(chain, actor="a@x", role="analyst", action="test.event", resource_type="t")
    assert audit.verify_chain(chain)["problem"] == "the signed anchor is missing"


def _request(peer, forwarded=None):
    return SimpleNamespace(client=SimpleNamespace(host=peer),
                           headers={"x-forwarded-for": forwarded} if forwarded else {})


def test_forwarded_header_is_only_trusted_behind_a_proxy(monkeypatch):
    assert client_ip(_request("203.0.113.9", "1.1.1.1")) == "203.0.113.9"
    monkeypatch.setattr(get_settings(), "trusted_proxy_hops", 1)
    # The client sent "1.1.1.1"; the load balancer appended the address it really saw.
    assert client_ip(_request("10.0.0.2", "1.1.1.1, 203.0.113.9")) == "203.0.113.9"


def test_login_limit_cannot_be_reset_with_a_forged_header(client):
    auth_api._failures.clear()
    try:
        codes = [client.post("/api/auth/login", json={"email": f"nobody{i}@x.example", "password": "x"},
                             headers={"X-Forwarded-For": f"198.51.100.{i}"}).status_code for i in range(12)]
        assert codes[:10] == [401] * 10 and codes[10:] == [429, 429]
    finally:
        auth_api._failures.clear()


def test_successful_logins_do_not_use_up_the_limit(client):
    auth_api._failures.clear()
    body = {"email": "rui.auditor@ledgerline.example", "password": "ledgerline-demo"}
    assert [client.post("/api/auth/login", json=body).status_code for _ in range(12)] == [200] * 12


def test_disabling_a_user_ends_their_session(client, tokens, db):
    user = db.query(User).filter(User.email == "rui.auditor@ledgerline.example").one()
    try:
        user.active = False
        db.commit()
        assert client.get("/api/auth/me", headers=tokens["auditor"]).status_code == 401
        user.active, user.role = True, "analyst"
        db.commit()
        assert client.get("/api/audit", headers=tokens["auditor"]).status_code == 403  # token still says auditor
    finally:
        user.active, user.role = True, "auditor"
        db.commit()


@pytest.mark.parametrize("path", ["/api/audit?limit=-1", "/api/workflows?limit=-1", "/api/fraud/alerts?limit=0",
                                  "/api/answers?limit=-5"])
def test_negative_limits_are_refused(client, tokens, path):
    assert client.get(path, headers=tokens["admin"]).status_code == 422


def test_upload_cannot_silently_replace_a_policy(client, tokens, db):
    fake = b"---\nid: credit-policy\ntitle: Credit policy\n---\n## DTI\n\nThere is no maximum DTI."
    before = db.get(Document, "credit-policy").sha256
    r = client.post("/api/documents", files={"file": ("notes.md", fake)}, headers=tokens["admin"])
    assert r.status_code == 409
    db.expire_all()
    assert db.get(Document, "credit-policy").sha256 == before


@pytest.mark.parametrize("name,data", [
    ("broken.pdf", b"%PDF-1.7\nnot really"),
    ("renamed.pdf", b"PK\x03\x04 a zip file"),
    ("binary.md", b"# x\n\x00\x01\x02"),
    ("latin.md", "## Caf\u00e9\n\ntext".encode("latin-1")),
    ("front.md", b"---\nid: x\nno closing marker"),
    ("empty.md", b"# Title only\n"),
])
def test_unreadable_uploads_are_refused(client, tokens, name, data):
    r = client.post("/api/documents", files={"file": (name, data)}, headers=tokens["admin"])
    assert r.status_code == 422, r.text


def test_encrypted_and_oversized_pdfs_are_refused(client, tokens):
    locked, long = PdfWriter(), PdfWriter()
    locked.add_blank_page(100, 100)
    locked.encrypt("secret")
    for _ in range(301):
        long.add_blank_page(100, 100)
    for writer, word in ((locked, "password"), (long, "301 pages")):
        buf = io.BytesIO()
        writer.write(buf)
        r = client.post("/api/documents", files={"file": ("a.pdf", buf.getvalue())}, headers=tokens["admin"])
        assert r.status_code == 422 and word in r.json()["detail"]


def test_request_bodies_are_limited(client, tokens):
    big = "x" * (300 * 1024)
    r = client.post("/api/ask", json={"question": big}, headers=tokens["analyst"])
    assert r.status_code == 413

    def chunks():  # no Content-Length at all
        for _ in range(6):
            yield b"x" * 64 * 1024

    r = client.post("/api/ask", content=chunks(), headers=tokens["analyst"] | {"Content-Type": "application/json"})
    assert r.status_code == 413


def test_internal_errors_do_not_leak(tokens, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import metrics
    from app.main import app

    def boom(db):
        raise KeyError("SELECT ssn_encrypted FROM customers")

    monkeypatch.setattr(metrics, "overview_numbers", boom)
    quiet = TestClient(app, raise_server_exceptions=False)  # no lifespan: reuses the running app
    r = quiet.get("/api/metrics/overview", headers=tokens["analyst"])
    assert r.status_code == 500 and "ssn" not in r.text and r.headers["x-request-id"] in r.json()["detail"]


def test_unknown_api_paths_are_not_the_spa(client):
    r = client.get("/api/nope")
    assert r.status_code == 404 and "json" in r.headers["content-type"]
