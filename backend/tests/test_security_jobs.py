"""Security analysis async job endpoints."""
from __future__ import annotations

import time

from fastapi.testclient import TestClient

from app.api.main import create_app


def _draft() -> dict:
    return {
        "title": "Test",
        "summary": "Test system",
        "requirements": [
            {"id": "req_1", "text": "User can do a thing", "kind": "functional", "source": "inferred"}
        ],
        "components": [
            {
                "id": "cmp_client",
                "name": "Client",
                "type": "client",
                "description": "Client",
                "assumed": False,
                "requirement_refs": ["req_1"],
                "attributes": {},
            },
            {
                "id": "cmp_service",
                "name": "Service",
                "type": "service",
                "description": "Service",
                "assumed": False,
                "requirement_refs": ["req_1"],
                "attributes": {},
            },
        ],
        "connections": [
            {
                "id": "cnx_1",
                "from": "cmp_client",
                "to": "cmp_service",
                "label": "calls",
                "type": "sync",
                "assumed": False,
                "requirement_refs": ["req_1"],
            }
        ],
        "groups": [],
        "assumptions": [],
        "flags": [],
    }


def _post_security(client: TestClient, draft: dict | None = None):
    return client.post("/api/security", json={"current_architecture": draft or _draft()})


def test_security_post_returns_202_job_id() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        response = _post_security(client)
        assert response.status_code == 202
        body = response.json()
        assert body["job_id"]
        assert body["state"] in {"queued", "running", "succeeded"}
        assert body["started_at"]
        assert body["max_wait_seconds"] == 30


def test_security_job_poll_succeeds() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        accepted = _post_security(client).json()
        job_id = accepted["job_id"]

        terminal = None
        for _ in range(200):
            response = client.get(f"/api/security/{job_id}")
            assert response.status_code == 200
            body = response.json()
            if body["state"] in {"succeeded", "failed", "timeout"}:
                terminal = body
                break
            time.sleep(0.01)

        assert terminal is not None, "security job did not reach terminal state"
        assert terminal["state"] == "succeeded"
        assert terminal["result"] is not None
        assert "passed" in terminal["result"]
        assert "findings" in terminal["result"]


def test_security_job_unknown_returns_404() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        response = client.get("/api/security/unknown-job")
        assert response.status_code == 404
        body = response.json()
        assert body["error"]["code"] == "not_found"
