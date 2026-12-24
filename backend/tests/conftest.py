import os
import tempfile

import pytest

_tmp = tempfile.mkdtemp(prefix="ledgerline-test-")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_tmp}/test.db")
os.environ["LLM_PROVIDER"] = "mock"
os.environ["SEED_DEMO_DATA"] = "true"
os.environ["APP_ENV"] = "test"
os.environ["RECOVERY_INTERVAL_SECONDS"] = "3600"  # tests call recover() themselves

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

PASSWORD = "ledgerline-demo"
USERS = {
    "analyst": "maya.analyst@ledgerline.example",
    "approver": "theo.approver@ledgerline.example",
    "controller": "nadia.controller@ledgerline.example",
    "admin": "ines.admin@ledgerline.example",
    "auditor": "rui.auditor@ledgerline.example",
}


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:  # runs startup: schema, model, seed
        yield c


@pytest.fixture(scope="session")
def tokens(client):
    out = {}
    for role, email in USERS.items():
        r = client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
        assert r.status_code == 200, r.text
        out[role] = {"Authorization": f"Bearer {r.json()['access_token']}"}
    return out


@pytest.fixture
def db(client):
    from app.db import SessionLocal

    s = SessionLocal()
    yield s
    s.close()
