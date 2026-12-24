"""Narratives as claims tied to evidence.

A SAR narrative or a notice is a list of claims. Each claim names the evidence items it rests
on, and code checks the claim against them: every amount, count, date and record id in the text
has to appear in the cited evidence. The model drafts; a claim that fails the check blocks the
filing until a person fixes or removes it.
"""

from __future__ import annotations

import re
import unicodedata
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
MONTHS |= {m[:3]: i for m, i in MONTHS.items()} | {"sept": 9}
# An id carries a digit, so a word in capitals is not one. Alerts have 12 hexadecimal characters: their
# digits are a name, never an amount or a count.
ID = re.compile(r"\b(?:[A-Z]{1,4}-(?=[A-Z0-9-]*[0-9])[A-Z0-9]+(?:-[A-Z0-9]+)*|T(?=[A-Z]*[0-9])[A-Z0-9]{8,13}|[0-9a-f]{12})\b")
ISO_DATE = re.compile(r"\b([0-9]{4})-([0-9]{2})-([0-9]{2})\b")
MONTH_DAY = re.compile(r"\b([A-Z][a-z]+)\.? ([0-9]{1,2})(?:,? ([0-9]{4}))?\b")
DAY_MONTH = re.compile(r"\b([0-9]{1,2}) ([A-Z][a-z]+)\.?(?: ([0-9]{4}))?\b")
SCALES = {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "bn": 1e9, "billion": 1e9}
NUMBER = re.compile(r"([$€£]?)([0-9]{1,3}(?:,[0-9]{3})+(?![0-9])|[0-9]+)(\.[0-9]+)?"
                    r"(?:(k|m|bn)\b| (thousand|million|billion)\b)?(%| percent\b)?", re.I)
WORDS = {w: i for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen "
    "eighteen nineteen".split())}
WORDS |= {w: i * 10 for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
GROUPS = {"dozen": 12, "hundred": 100, "thousand": 1_000, "million": 1_000_000, "billion": 1_000_000_000}


class Evidence:
    """Numbered facts gathered by the steps, with where each came from."""

    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, label: str, value: Any, source: str, ref: str | None = None) -> str:
        eid = f"E{len(self.items) + 1}"
        self.items.append({"id": eid, "label": label, "value": str(value), "source": source, "ref": ref})
        return eid


def _spelled(text: str) -> set[float]:
    """Numbers written as words: "twelve", "thirty-five", "two hundred". "One" and "zero" alone are
    left out, since "one of them" is not a count."""
    out, total, current, last = set(), 0, 0, None

    def close():
        if last is not None and not (last in ("one", "zero") and total + current <= 1):
            out.add(float(total + current))

    for w in re.findall(r"[a-z]+", text.lower()) + [""]:
        if w in GROUPS and last is not None:
            if GROUPS[w] >= 1_000:
                total, current = total + max(current, 1) * GROUPS[w], 0
            else:
                current = max(current, 1) * GROUPS[w]
        elif w in WORDS and last is not None and (last in GROUPS or (last in WORDS and WORDS[last] >= 20 and 0 < WORDS[w] < 10)):
            current += WORDS[w]
        else:
            close()
            total, last = 0, None
            if w not in WORDS and w not in GROUPS:
                continue
            total, current = (GROUPS[w], 0) if GROUPS.get(w, 0) >= 1_000 else (0, WORDS.get(w, GROUPS.get(w)))
        last = w
    return out


def _facts(text: str) -> dict[str, set]:
    """The checkable tokens in a text: ids, dates (year or None, month, day) and numbers with their unit."""
    text = re.sub(r"\d", lambda m: str(unicodedata.decimal(m[0])), text)  # digits of any script
    ids, dates, numbers = set(ID.findall(text)), set(), set()

    def take(year, month, day, match) -> str:
        key = month.lower()
        if not key.isdigit() and key not in MONTHS:
            return match[0]
        dates.add((int(year) if year else None, MONTHS.get(key) or int(month), int(day)))
        return " "

    rest = ISO_DATE.sub(lambda m: take(m[1], m[2], m[3], m), ID.sub(" ", text))
    rest = MONTH_DAY.sub(lambda m: take(m[3], m[1], m[2], m), rest)
    rest = DAY_MONTH.sub(lambda m: take(m[3], m[2], m[1], m), rest)

    def number(m) -> str:
        value = float(m[2].replace(",", "") + (m[3] or "")) * SCALES.get((m[4] or m[5] or "").lower(), 1)
        numbers.add((m[1] or ("%" if m[6] else ""), round(value, 2)))
        return " "

    rest = NUMBER.sub(number, rest)
    return {"ids": ids, "dates": dates, "numbers": numbers | {("", n) for n in _spelled(rest)}}


def _date_ok(said: tuple, known: set[tuple]) -> bool:
    return any(said[1:] == k[1:] and (said[0] is None or said[0] == k[0]) for k in known)


def _number_ok(said: tuple[str, float], known: set[tuple[str, float]]) -> bool:
    """"$14,820" may stand for 14,820.35; "$14,000" may not, and neither may "$30" for 30 days."""
    unit, n = said
    return any(unit in ("", u) and (abs(n - k) < 0.005 or (k >= 100 and n == int(n) and round(k) == n)) for u, k in known)


def _show(said: tuple[str, float]) -> str:
    unit, n = said
    text = f"{n:,.2f}".removesuffix(".00")
    return text + "%" if unit == "%" else unit + text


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
            issues += [(f"{y}-" if y else "") + f"{m:02d}-{d:02d} is not a date in the cited evidence"
                       for y, m, d in sorted(said["dates"], key=lambda x: (x[0] or 0, *x[1:]))
                       if not _date_ok((y, m, d), source["dates"])]
            issues += [f"{_show(n)} is not in the cited evidence"
                       for n in sorted(said["numbers"], key=lambda x: (x[1], x[0])) if not _number_ok(n, source["numbers"])]
        out.append({"text": text, "evidence": cited, "issues": issues})
    return out


def draft(claims: list[dict], evidence: list[dict], version: int = 1, edited_by: list[str] | None = None) -> dict:
    checked = check(claims, evidence)
    return {"version": version, "claims": checked, "evidence": evidence, "edited_by": edited_by or [],
            "unsupported": sum(1 for c in checked if c["issues"])}


def narrative(d: dict) -> str:
    return " ".join(c["text"] for c in d["claims"])
