"""Resolve signing/encryption keys.

In production every key must come from the environment (Secrets Manager on AWS) and the
app refuses to start without it. In development a random key is generated once and kept in
data/.dev-keys.json (git-ignored), so encrypted demo data survives restarts.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets

from app.config import get_settings


def _dev_keys() -> dict[str, str]:
    settings = get_settings()
    path = settings.dev_keys_file or settings.data_dir / ".dev-keys.json"
    if path.exists():
        return json.loads(path.read_text())
    keys = {
        "jwt_secret": secrets.token_urlsafe(48),
        "field_encryption_key": base64.urlsafe_b64encode(os.urandom(32)).decode(),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(keys))
    path.chmod(0o600)
    return keys


def get_key(name: str) -> str:
    settings = get_settings()
    value = getattr(settings, name)
    if value:
        return value
    if settings.is_production:
        raise RuntimeError(f"{name.upper()} must be set in production")
    return _dev_keys()[name]


def derive_key(purpose: str) -> bytes:
    """A separate key per purpose, derived from the field encryption key, which every
    deployment already has to provide."""
    return hmac.new(get_key("field_encryption_key").encode(), f"ledgerline:{purpose}".encode(), hashlib.sha256).digest()
