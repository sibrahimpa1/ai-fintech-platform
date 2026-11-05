import jwt


def test_login_rejects_wrong_password(client):
    r = client.post("/api/auth/login", json={"email": "maya.analyst@ledgerline.example", "password": "nope"})
    assert r.status_code == 401


def test_requires_token(client):
    assert client.get("/api/workflows").status_code == 401


def test_tampered_token_rejected(client, tokens):
    token = tokens["analyst"]["Authorization"].split()[1]
    claims = jwt.decode(token, options={"verify_signature": False})
    claims["role"] = "admin"  # privilege escalation attempt
    forged = jwt.encode(claims, "an-attacker-guessed-secret-of-32-bytes!", algorithm="HS256")
    assert client.get("/api/audit", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_role_permissions(client, tokens):
    assert client.get("/api/audit", headers=tokens["analyst"]).status_code == 403
    assert client.get("/api/audit", headers=tokens["auditor"]).status_code == 200
    assert client.post("/api/ask", json={"question": "What is the NSF fee?"}, headers=tokens["auditor"]).status_code == 403
    assert client.post("/api/workflows", json={"workflow": "loan_review", "subject_id": "LA-5001"},
                       headers=tokens["auditor"]).status_code == 403
    files = {"file": ("x.md", b"# X\n\n## A\n\nhello", "text/markdown")}
    assert client.post("/api/documents", files=files, headers=tokens["analyst"]).status_code == 403


def test_me_lists_permissions(client, tokens):
    me = client.get("/api/auth/me", headers=tokens["approver"]).json()
    assert me["role"] == "approver" and "approvals:decide" in me["permissions"]


def test_security_headers(client):
    r = client.get("/api/health")
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["cache-control"] == "no-store"
    assert "default-src 'self'" in r.headers["content-security-policy"]
