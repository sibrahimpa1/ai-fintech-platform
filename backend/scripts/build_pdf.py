"""Render a corpus Markdown document to a PDF, to demo PDF ingestion with page citations.

    uv run python scripts/build_pdf.py data/corpus/q3-2026-quarterly-report.md

The PDF is written next to the Markdown file and takes precedence over it at ingest time.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

from fpdf import FPDF

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.rag.ingest import _front_matter  # noqa: E402

ASCII = {"—": "-", "–": "-", "’": "'", "‘": "'", "“": '"', "”": '"',
         "…": "...", " ": " ", "−": "-", "≥": ">=", "≤": "<=", "×": "x"}


def ascii_text(s: str) -> str:
    for k, v in ASCII.items():
        s = s.replace(k, v)
    return s.encode("latin-1", "replace").decode("latin-1")


class Report(FPDF):
    def __init__(self, title: str):
        super().__init__(format="Letter")
        self.doc_title = title
        self.set_margins(18, 18, 18)
        self.set_auto_page_break(True, 18)

    def header(self):
        self.set_font("Helvetica", "", 8)
        self.set_text_color(110)
        self.cell(0, 6, ascii_text(f"Ledgerline Financial, Inc. | {self.doc_title}"), align="L")
        self.ln(8)
        self.set_text_color(0)

    def footer(self):
        self.set_y(-14)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(110)
        self.cell(0, 6, f"Page {self.page_no()}", align="C")


def render(md_path: Path) -> Path:
    meta, body = _front_matter(md_path.read_text(encoding="utf-8"))
    pdf = Report(meta.get("title", md_path.stem))
    pdf.set_title(ascii_text(meta.get("title", md_path.stem)))
    pdf.set_author(ascii_text(meta.get("owner", "")))
    pdf.set_subject(meta.get("doc_type", "report"))
    pdf.set_keywords(f"id:{meta.get('id', md_path.stem)} version:{meta.get('version', '')} "
                     f"effective:{meta.get('effective_date', '')}")
    pdf.add_page()
    table: list[list[str]] = []
    first_h2 = True

    def flush_table():
        nonlocal table
        if not table:
            return
        pdf.set_font("Helvetica", "", 9)
        with pdf.table(text_align="LEFT", line_height=5.5, first_row_as_headings=True) as t:
            for row in table:
                r = t.row()
                for cell in row:
                    r.cell(ascii_text(cell.replace("**", "")))
        pdf.ln(3)
        table = []

    for line in body.splitlines():
        s = line.strip()
        if s.startswith("|"):
            cells = [c.strip() for c in s.strip("|").split("|")]
            if not all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
                table.append(cells)
            continue
        flush_table()
        if s.startswith("# "):
            pdf.set_font("Helvetica", "B", 17)
            pdf.multi_cell(0, 8, ascii_text(s[2:]))
            pdf.ln(2)
        elif s.startswith("## "):
            # Major sections start on a new page, so page citations are meaningful.
            if not first_h2 and pdf.get_y() > 150:
                pdf.add_page()
            first_h2 = False
            pdf.ln(2)
            pdf.set_font("Helvetica", "B", 13)
            pdf.multi_cell(0, 7, ascii_text(s[3:]))
            pdf.ln(1)
        elif s.startswith("### "):
            pdf.set_font("Helvetica", "B", 11)
            pdf.multi_cell(0, 6, ascii_text(s[4:]))
        elif s:
            pdf.set_font("Helvetica", "", 10)
            text = re.sub(r"\*\*(.+?)\*\*", r"\1", s)
            text = re.sub(r"^[-*]\s+", "- ", text)
            pdf.multi_cell(0, 5.2, ascii_text(text))
            pdf.ln(1.5)
    flush_table()
    out = md_path.with_suffix(".pdf")
    pdf.output(str(out))
    return out


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        print("wrote", render(Path(arg)))
