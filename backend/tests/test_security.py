import re
from collections import Counter

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.db import Base
from app.models import AuditEvent, Customer, PlatformMeta
from app.security import audit
from app.security.crypto import decrypt, encrypt
from app.security.pii import mask_obj, mask_text


def _fresh_session(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path}/audit.db")
    Base.metadata.create_all(engine, tables=[AuditEvent.__table__, PlatformMeta.__table__])
    return sessionmaker(bind=engine)()


def test_audit_chain_detects_tampering(tmp_path):
    db = _fresh_session(tmp_path)
    for i in range(5):
        audit.record(db, actor="a@x", role="analyst", action="test.event", resource_type="t", resource_id=str(i),
                     details={"amount": 100 * i})
    assert audit.verify_chain(db) == {"valid": True, "checked": 5, "head_hash": db.get(AuditEvent, 5).hash}

    db.execute(text("UPDATE audit_events SET details = '{\"amount\": 1}' WHERE seq = 3"))
    db.commit()
    result = audit.verify_chain(db)
    assert result["valid"] is False and result["broken_at"] == 3


def test_audit_chain_detects_deletion(tmp_path):
    db = _fresh_session(tmp_path)
    for i in range(4):
        audit.record(db, actor="a@x", role="analyst", action="test.event", resource_type="t")
    db.execute(text("DELETE FROM audit_events WHERE seq = 2"))
    db.commit()
    assert audit.verify_chain(db)["valid"] is False


def test_seeded_chain_is_valid(client, tokens):
    r = client.get("/api/audit/verify", headers=tokens["auditor"]).json()
    assert r["valid"] and r["checked"] > 100


def test_pii_masking():
    counts = Counter()
    masked = mask_text("SSN 123-45-6789, card 4111 1111 1111 1111, mail jo@example.com, call (415) 555-0199", counts)
    assert "123-45-6789" not in masked and "4111" not in masked and "jo@example.com" not in masked
    assert counts["ssn"] == 1 and counts["card"] == 1 and counts["email"] == 1 and counts["phone"] == 1
    assert mask_obj({"ssn": "123-45-6789", "nested": {"email": "a@b.co", "amount": 12}}) == {
        "ssn": "[SSN]", "nested": {"email": "[EMAIL]", "amount": 12}}


def test_restricted_fields_encrypted_at_rest(db):
    c = db.get(Customer, "C-1001")
    plain = decrypt(c.ssn_encrypted)
    assert re.fullmatch(r"\d{3}-\d{2}-\d{4}", plain) and plain.endswith(c.ssn_last4)
    assert plain not in c.ssn_encrypted  # stored value is ciphertext
    assert decrypt(encrypt("secret")) == "secret"


def test_llm_calls_are_audited_without_raw_prompt(db, client, tokens):
    client.post("/api/ask", json={"question": "What is the fee for an outgoing domestic wire?"},
                headers=tokens["analyst"])
    ev = db.query(AuditEvent).filter(AuditEvent.action == "llm.call").order_by(AuditEvent.seq.desc()).first()
    assert ev is not None and len(ev.details["prompt_sha256"]) == 64 and "prompt" not in ev.details
