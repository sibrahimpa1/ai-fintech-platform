from pathlib import Path

from app.config import get_settings
from app.rag.answer import Sentence, answer_question, verify
from app.rag.ingest import _tables_to_sentences, parse_markdown, parse_pdf
from app.rag.retriever import search

CORPUS = get_settings().corpus_dir


def test_markdown_sections_and_front_matter():
    doc = parse_markdown(CORPUS / "credit-policy.md")
    assert doc.id == "credit-policy" and doc.doc_type == "policy" and doc.version
    assert len(doc.sections) >= 6 and all(s[0] for s in doc.sections)


def test_pdf_has_page_numbers_and_no_running_header():
    doc = parse_pdf(CORPUS / "q3-2026-quarterly-report.pdf")
    assert doc.id == "q3-2026-quarterly-report" and doc.pages >= 3
    pages = {p for _, p, _ in doc.sections}
    assert len(pages) >= 3
    assert not any("Page 1" in t for _, _, t in doc.sections)


def test_tables_become_sentences():
    out = _tables_to_sentences("| Tier | Score | APR |\n| --- | --- | --- |\n| A | 760+ | 7.99% |")
    assert out.strip() == "A - Score: 760+; APR: 7.99%."


def test_hybrid_search_finds_paraphrase(db):
    hits = search(db, "How high can a borrower's debt be relative to their income for a personal loan?", k=3)
    assert hits[0].document_id == "credit-policy"
    assert any("43%" in h.text for h in hits)


def test_answer_has_valid_citations(db):
    a = answer_question(db, "What is the fee for an outgoing international wire?", persist=False)
    assert not a.refused and a.grounded and "$45" in a.answer
    assert a.citations and all(c["document_id"] == "fee-schedule" for c in a.citations)


def test_off_topic_question_is_declined(db):
    # Near-miss questions (in-domain but not covered) are measured by the eval set instead;
    # the offline gate only reliably catches clearly unrelated questions.
    a = answer_question(db, "What will the weather be like in Harborview tomorrow afternoon?", persist=False)
    assert a.refused and not a.citations


def test_verifier_flags_invented_number(db):
    hits = search(db, "SAR filing deadline", k=2)
    good = Sentence("A SAR is filed within 30 calendar days of initial detection.", [1])
    bad = Sentence("A SAR is filed within 45 calendar days of initial detection.", [1])
    verify([good, bad], hits)
    assert good.supported
    assert not bad.supported and any("45" in i for i in bad.issues)


def test_verifier_rejects_citation_out_of_range(db):
    hits = search(db, "wire fee", k=2)
    s = Sentence("Outgoing international wires cost $45.", [7])
    verify([s], hits)
    assert not s.supported


def test_ask_endpoint_persists_review_record(client, tokens):
    r = client.post("/api/ask", json={"question": "How long do customers have to dispute a card transaction?"},
                    headers=tokens["analyst"])
    assert r.status_code == 200
    body = r.json()
    assert body["citations"] and body["id"]
    rows = client.get("/api/answers", headers=tokens["auditor"]).json()
    assert any(row["id"] == body["id"] for row in rows)


def test_upload_markdown_document(client, tokens):
    md = b"---\nid: travel-policy\ntitle: Travel Policy\ndoc_type: policy\n---\n# Travel Policy\n\n## Per diem\n\nThe meal per diem is $85 per day."
    r = client.post("/api/documents", files={"file": ("travel.md", md, "text/markdown")}, headers=tokens["admin"])
    assert r.status_code == 201 and r.json()["id"] == "travel-policy"
    a = client.post("/api/ask", json={"question": "What is the meal per diem when travelling?"},
                    headers=tokens["analyst"]).json()
    assert "$85" in a["answer"]
    assert Path(CORPUS / "travel.md").exists() is False  # uploads are stored in the DB, not the corpus folder
