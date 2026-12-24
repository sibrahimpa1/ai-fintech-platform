"""Mask Restricted data before it leaves the platform (LLM prompts, logs).

The information security policy says Restricted data (SSNs, account and card numbers)
must be masked before being sent to any third-party model provider. Everything passed to
an LLM goes through `mask_text` / `mask_obj`, and the masking counts are written to the
audit log with each model call.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

PATTERNS: list[tuple[str, re.Pattern[str], str]] = [
    ("iban", re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})\b"), "[IBAN]"),
    ("ssn", re.compile(r"\b\d{3}-\d{2}-\d{4}\b"), "[SSN]"),
    ("card", re.compile(r"\b(?:\d[ -]?){13,16}\b"), "[CARD]"),
    ("account", re.compile(r"\b\d{9,12}\b"), "[ACCOUNT]"),
    ("email", re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), "[EMAIL]"),
    ("phone", re.compile(r"\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b"), "[PHONE]"),
]

SENSITIVE_KEYS = {"ssn", "email", "phone", "dob", "address", "account_number", "number"}


def mask_text(text: str, counts: Counter | None = None) -> str:
    for name, pattern, replacement in PATTERNS:
        text, n = pattern.subn(replacement, text)
        if counts is not None and n:
            counts[name] += n
    return text


def mask_obj(obj: Any, counts: Counter | None = None) -> Any:
    """Recursively mask a JSON-like structure. Known sensitive keys are dropped to a tag."""
    if isinstance(obj, dict):
        out = {}
        for key, value in obj.items():
            if key.lower() in SENSITIVE_KEYS and value:
                out[key] = f"[{key.upper()}]"
                if counts is not None:
                    counts[key.lower()] += 1
            else:
                out[key] = mask_obj(value, counts)
        return out
    if isinstance(obj, list):
        return [mask_obj(v, counts) for v in obj]
    if isinstance(obj, str):
        return mask_text(obj, counts)
    return obj
