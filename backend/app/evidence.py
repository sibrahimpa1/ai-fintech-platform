"""Narratives as claims tied to evidence.

A SAR narrative or a notice is a list of claims. Each claim names the evidence items it rests
on, and code checks the claim against them: every amount, count, date and record id in the text
has to appear in the cited evidence. The model drafts; a claim that fails the check blocks the
filing until a person fixes or removes it.
"""

from __future__ import annotations

import re
from typing import Any

CLAIMS_SCHEMA = {
    "type": "object",
    "properties": {
        "claims": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "evidence": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["text", "evidence"],
                "additionalProperties": False,
            },
        },
        "recommendation": {"type": "string", "enum": ["file_sar", "close"]},
    },
    "required": ["claims", "recommendation"],
    "additionalProperties": False,
}

MONTHS = {m: i for i, m in enumerate(
    "january february march april may june july august september october november december".split(), 1)}
ID = re.compile(r"\b(?:[A-Z]{1,4}-[A-Z0-9]+(?:-[A-Z0-9]+)*|T[A-Z0-9]{8,13})\b")
ISO_DATE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
LONG_DATE = re.compile(r"\b([A-Z][a-z]+) (\d{1,2})(?:, (\d{4}))?\b")
NUMBER = re.compile(r"\$?\d[\d,]*(?:\.\d+)?%?")
WORDS = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve".split())}


class Evidence:
    """Numbered facts gathered by the steps, with where each came from."""

    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, label: str, value: Any, source: str, ref: str | None = None) -> str:
        eid = f"E{len(self.items) + 1}"
        self.items.append({"id": eid, "label": label, "value": str(value), "source": source, "ref": ref})
        return eid


def _facts(text: str) -> dict[str, set]:
    """The checkable tokens in a text: ids, dates (month, day) and numbers."""
    ids = set(ID.findall(text))
    rest = ID.sub(" ", text)
    dates = {(int(m), int(d)) for _, m, d in ISO_DATE.findall(rest)}
    rest = ISO_DATE.sub(" ", rest)
    for month, day, year in LONG_DATE.findall(rest):
        if month.lower() in MONTHS:
            dates.add((MONTHS[month.lower()], int(day)))
            rest = rest.replace(f"{month} {day}" + (f", {year}" if year else ""), " ")
    numbers = set()
    for raw in NUMBER.findall(rest):
        try:
            numbers.add(round(float(raw.strip("$%").replace(",", "").rstrip(".")), 2))
        except ValueError:
            continue
    numbers |= {float(WORDS[w]) for w in re.findall(r"[a-z]+", rest.lower()) if w in WORDS and w not in ("one", "zero")}
    return {"ids": ids, "dates": dates, "numbers": numbers}


def _number_ok(n: float, known: set[float]) -> bool:
    # "$14,820" may stand for 14,820.35; "$14,000" may not.
    return any(abs(n - k) < 0.005 or (n == int(n) and round(k) == n) for k in known)


def check(claims: list[dict], evidence: list[dict]) -> list[dict]:
    """Return the claims with `issues`: an empty list means the claim is supported."""
    by_id = {e["id"]: e for e in evidence}
    out = []
    for claim in claims:
        text = " ".join(str(claim.get("text", "")).split())
        cited = [e for e in dict.fromkeys(claim.get("evidence") or [])]
        issues = [f"{e} does not exist" for e in cited if e not in by_id]
        cited = [e for e in cited if e in by_id]
        if not cited:
            issues.append("No evidence cited")
        else:
            source = _facts(" ".join(f"{by_id[e]['label']} {by_id[e]['value']} {by_id[e].get('ref') or ''}" for e in cited))
            said = _facts(text)
            issues += [f"{i} is not in the cited evidence" for i in sorted(said["ids"] - source["ids"])]
            issues += [f"{m:02d}-{d:02d} is not a date in the cited evidence" for m, d in sorted(said["dates"] - source["dates"])]
            issues += [f"{n:,.2f}".removesuffix(".00") + " is not in the cited evidence"
                       for n in sorted(said["numbers"]) if not _number_ok(n, source["numbers"])]
        out.append({"text": text, "evidence": cited, "issues": issues})
    return out


def draft(claims: list[dict], evidence: list[dict], version: int = 1, edited_by: list[str] | None = None) -> dict:
    checked = check(claims, evidence)
    return {"version": version, "claims": checked, "evidence": evidence, "edited_by": edited_by or [],
            "unsupported": sum(1 for c in checked if c["issues"])}


def narrative(d: dict) -> str:
    return " ".join(c["text"] for c in d["claims"])
