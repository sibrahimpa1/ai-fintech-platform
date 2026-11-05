"""Field-level encryption for Restricted data (SSNs, full account numbers).

Uses Fernet (AES-128-CBC + HMAC-SHA256, authenticated). In AWS the key lives in Secrets
Manager; the database itself is also encrypted at rest with KMS, so a leaked DB snapshot
still does not expose these fields.
"""

from __future__ import annotations

from functools import lru_cache

from cryptography.fernet import Fernet

from app.security.secrets import get_key


@lru_cache
def _fernet() -> Fernet:
    return Fernet(get_key("field_encryption_key").encode())


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    return _fernet().decrypt(token.encode()).decode()
