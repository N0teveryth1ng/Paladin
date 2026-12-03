"""Tests for Master Orchestrator analyze-all and constitutional arbitration."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.api.main import create_app
from app.model.architecture import ArchitectureDraft
from tests.fixtures.api.fake_client import success_draft


def _draft() -> ArchitectureDraft:
    return ArchitectureDraft.model_validate(success_draft())


def _post(client: TestClient, path: str, payload: dict):
    return client.post(path, json=payload)


def test_analyze_all_returns_isolated_subagent_results() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        draft = _draft()
        resp = _post(
            client,
            "/api/analyze-all",
            {
                "current_architecture": draft.model_dump(mode="json"),
                "peak_rps": 100,
                "duration_s": 60,
            },
        )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "simulation" in body
    assert "cost" in body
    assert "security" in body
    assert "ok" in body["simulation"]
    assert "total_monthly_bill_usd" in body["cost"] or "monthly_total_usd" in body["cost"]
    assert "passed" in body["security"]
    assert "findings" in body["security"]


def test_arbitrate_patch_rejects_public_db_exposure() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        draft = _draft()
        resp = _post(
            client,
            "/api/arbitrate-patch",
            {
                "current_architecture": draft.model_dump(mode="json"),
                "peak_rps": 100,
                "duration_s": 60,
                "proposed_patch": [
                    {
                        "op": "add_connection",
                        "connection": {
                            "id": "cnx_bad_public_db",
                            "from": "cmp_web",
                            "to": "cmp_db",
                            "type": "sync",
                            "label": "direct db",
                            "technology": "sql",
                            "requirement_refs": ["req_create"],
                            "assumed": False,
                            "rationale": None,
                        },
                    }
                ],
            },
        )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["accepted"] is False
    assert body["error"] == (
        "Patch rejected by Constitutional Arbitration: Introduces critical security violation."
    )
    assert any(v["rule"] == "no_public_database_exposure" for v in body["violations"])
    assert body["trade_off_summary"] is None


def test_arbitrate_patch_accepts_safe_patch_with_tradeoff() -> None:
    app = create_app(bundle=None)
    with TestClient(app) as client:
        draft = _draft()
        # Ensure baseline has no dropped requests at this RPS
        for c in draft.components:
            attrs = dict(c.attributes or {})
            attrs["capacity_rps"] = "10000"
            c.attributes = attrs
        resp = _post(
            client,
            "/api/arbitrate-patch",
            {
                "current_architecture": draft.model_dump(mode="json"),
                "peak_rps": 100,
                "duration_s": 60,
                "proposed_patch": [
                    {
                        "op": "add_component",
                        "component": {
                            "id": "cmp_obs",
                            "type": "observability",
                            "name": "Observability",
                            "technology": "CloudWatch",
                            "description": "Monitoring stack.",
                            "attributes": {},
                            "requirement_refs": ["req_create"],
                            "assumed": False,
                            "rationale": None,
                        },
                    }
                ],
            },
        )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["accepted"] is True
    assert body["error"] is None
    assert body["violations"] == []
    summary = body["trade_off_summary"]
    assert isinstance(summary["performance_improved"], bool)
    assert isinstance(summary["cost_delta_usd"], (int, float))
    assert isinstance(summary["security_new_issues"], int)
    assert isinstance(summary["description"], str)
    assert summary["description"]
