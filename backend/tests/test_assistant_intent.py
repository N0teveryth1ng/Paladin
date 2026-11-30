from __future__ import annotations

import re
from types import SimpleNamespace
from typing import Any

from app.api.assistant import (
    ASSISTANT_SYSTEM,
    _normalize_response,
    _run_refactor,
    _unique_id,
    build_assistant_messages,
)
from app.api.models import AssistantRequest, SimulationResult
from app.model.architecture import ArchitectureDraft
from tests.fixtures.api.fake_client import FakeClient, success_draft

ID_RULE = (
    "All connection IDs MUST match the regex ^cnx_[a-z0-9_]{1,40}$ and all component IDs "
    "MUST match ^cmp_[a-z0-9_]{1,40}$. Do not use uppercase letters or dashes."
)


def _req(msg: str = "x", architecture: ArchitectureDraft | None = None):
    return AssistantRequest(message=msg, messages=[], current_architecture=architecture)


def _draft() -> ArchitectureDraft:
    return ArchitectureDraft.model_validate(success_draft())


def test_review_with_ops_preserved():
    raw = {
        "kind": "review",
        "reply": "Found issues",
        "operations": [{"op": "add_component", "id": None, "name": None, "summary": None, "component": {"id": "c1", "name": "WAF", "type": "api_gateway", "description": "waf", "requirement_refs": ["req_1"]}, "connection": None, "group": None, "patch": None, "operations": None}],
        "redesign_prompt": None,
    }
    res = _normalize_response(raw, _req("review this"))
    assert res.kind == "review"
    assert len(res.operations) == 1
    assert res.redesign_prompt is None


def test_small_edit_without_ops_falls_back_to_chat():
    raw = {"kind": "small_edit", "reply": "ok", "operations": [], "redesign_prompt": None}
    res = _normalize_response(raw, _req("rename"))
    assert res.kind == "chat"
    assert res.operations == []


def test_major_redesign_forces_prompt():
    raw = {"kind": "major_redesign", "reply": "redesign", "operations": [], "redesign_prompt": None}
    res = _normalize_response(raw, _req("build a different system"))
    assert res.kind == "major_redesign"
    assert res.redesign_prompt == "build a different system"
    assert res.operations == []


def test_small_edit_sanitizes_generated_connection_ids_and_endpoints():
    raw_id = "CNX-" + "User-To-Database-" * 4
    raw_operations: list[dict[str, Any]] = [
        {
            "op": "add_component",
            "component": {"id": "CMP_User", "type": "client", "name": "User"},
        },
        {
            "op": "add_connection",
            "connection": {
                "id": raw_id,
                "from": "CMP_User",
                "to": "node_DB",
                "label": "read",
                "type": "sync",
                "requirement_refs": ["Req-1"],
            },
        },
    ]
    raw = {
        "kind": "small_edit",
        "reply": "Connected the user to the database.",
        "operations": raw_operations,
        "redesign_prompt": None,
    }

    result = _normalize_response(raw, _req("connect the user", _draft()))

    assert result.kind == "small_edit"
    component = result.operations[0].component
    connection = result.operations[1].connection
    assert component is not None and component["id"] == "cmp_user"
    assert connection is not None
    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", connection["id"])
    assert connection["id"].startswith("cnx_user_to_database")
    assert len(connection["id"][4:]) <= 40
    assert connection["from"] == component["id"]
    assert connection["to"] == "cmp_db"
    assert connection["requirement_refs"] == ["req_1"]
    # The sanitizer is pure: the raw model output is untouched.
    assert raw_operations[1]["connection"]["id"] == raw_id
    assert raw_operations[1]["connection"]["from"] == "CMP_User"


def test_endpoint_aliases_and_nested_refs_follow_renamed_component():
    raw_operations: list[dict[str, Any]] = [
        {"op": "add_component", "component": {"id": "Node-API Gateway v2", "name": "API"}},
        {
            "op": "add_connection",
            "connection": {
                "id": "Cnx-Api-To-Db",
                "from_id": "NODE-API-Gateway-v2",
                "to_id": "DB-Primary",
            },
        },
        {
            "op": "update_connection",
            "id": "cnx_api_db",
            "patch": {
                "source_id": "Node-API Gateway v2",
                "target_id": "DB-Primary",
                "members": ["CMP_User"],
                "parent_id": "GRP-Edge",
                "requirement_refs": ["Requirement-Main"],
            },
        },
        {
            "op": "update_node",
            "id": "CMP_User",
            "data": {
                "node_id": "DB-Primary",
                "connection_id": "Cnx-Api-To-Db",
                "canvas": {
                    "node": {"id": "NODE-API-Gateway-v2"},
                    "edge": {"id": "Cnx-Api-To-Db"},
                },
                "label": "unchanged",
            },
        },
        {
            "op": "bulk",
            "operations": [
                {
                    "op": "add_group",
                    "group": {
                        "id": "GRP-EDGE-CLUSTER",
                        "members": ["CMP_User"],
                        "parent_id": "Group-Root",
                    },
                }
            ],
        },
    ]
    raw = {
        "kind": "small_edit",
        "reply": "Updated the graph.",
        "operations": raw_operations,
        "redesign_prompt": None,
    }

    result = _normalize_response(raw, _req("update the graph", _draft()))

    assert result.kind == "small_edit"
    assert len(result.operations) == 5
    assert result.operations[0].component is not None
    assert result.operations[0].component["id"] == "cmp_api_gateway_v2"

    connection = result.operations[1].connection
    assert connection is not None
    assert connection["id"] == "cnx_api_to_db"
    assert connection["from"] == "cmp_api_gateway_v2"
    assert connection["to"] == "cmp_db_primary"
    assert not any(
        key in connection
        for key in ("from_id", "to_id", "source", "source_id", "target", "target_id")
    )

    patch = result.operations[2].patch
    assert patch is not None
    assert patch["from"] == "cmp_api_gateway_v2"
    assert patch["to"] == "cmp_db_primary"
    assert patch["members"] == ["cmp_user"]
    assert patch["parent_id"] == "grp_edge"
    assert patch["requirement_refs"] == ["req_main"]
    assert not any(
        key in patch for key in ("from_id", "to_id", "source_id", "target_id")
    )

    data = result.operations[3].data
    assert data is not None
    assert data["node_id"] == "cmp_db_primary"
    assert data["connection_id"] == "cnx_api_to_db"
    assert data["canvas"]["node"]["id"] == "cmp_api_gateway_v2"
    assert data["canvas"]["edge"]["id"] == "cnx_api_to_db"
    assert data["label"] == "unchanged"

    nested = result.operations[4].operations
    assert nested is not None
    group = nested[0]["group"]
    assert group["id"] == "grp_edge_cluster"
    assert group["members"] == ["cmp_user"]
    assert group["parent_id"] == "grp_root"


def test_colliding_generated_ids_get_deterministic_unique_suffixes():
    body = "a" * 50
    raw_operations: list[dict[str, Any]] = [
        {"op": "add_component", "component": {"id": "CMP-" + body}},
        {"op": "add_component", "component": {"id": "cmp_" + body}},
        {
            "op": "add_connection",
            "connection": {"id": "cnx_link", "from": "CMP-" + body, "to": "cmp_" + body},
        },
    ]
    raw = {
        "kind": "small_edit",
        "reply": "Done.",
        "operations": raw_operations,
        "redesign_prompt": None,
    }

    result = _normalize_response(raw, _req("add colliding nodes", _draft()))

    first = result.operations[0].component
    second = result.operations[1].component
    connection = result.operations[2].connection
    assert first is not None and second is not None and connection is not None
    assert first["id"] == "cmp_" + "a" * 40
    assert second["id"] == "cmp_" + "a" * 38 + "_2"
    assert first["id"] != second["id"]
    assert all(len(value["id"][4:]) <= 40 for value in (first, second))
    assert connection["from"] == first["id"]
    assert connection["to"] == second["id"]


def test_prompt_sentence_is_in_general_and_refactor_system_messages():
    assert ID_RULE in ASSISTANT_SYSTEM

    simulation = SimulationResult(
        ok=False,
        peak_rps=1000,
        duration_s=60,
        total_dropped_rps=0,
        estimated_cost_usd=0,
        node_loads=[],
        events=[],
        bottlenecks=[],
    )
    request = AssistantRequest(
        message="Fix the bottleneck",
        current_architecture=_draft(),
        simulation=simulation,
    )
    client = FakeClient([RuntimeError("stop before parsing")])
    _run_refactor(
        request,
        client,
        SimpleNamespace(max_tokens=1200, timeout_s=5),
        build_assistant_messages(request),
        1200,
    )

    system_messages = [
        message["content"] for message in client.messages[0] if message["role"] == "system"
    ]
    assert any(ID_RULE in content for content in system_messages)


def test_deterministic_unique_id_canonicalizes_long_api_dependency_edge():
    generated = _unique_id("cnx_api_dependency_cmp_circuit_breaker_auto_1", set())

    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", generated)
    assert generated.startswith("cnx_api_dependency_cmp_circuit_breaker_auto")
    assert len(generated[4:]) <= 40


def test_deterministic_unique_id_collision_suffixes_stay_within_limit():
    raw = "cnx_api_dependency_cmp_circuit_breaker_auto_1"
    base = _unique_id(raw, set())
    used = {base}

    second = _unique_id(raw, used)
    assert second != base
    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", second)
    assert len(second[4:]) <= 40
    assert second.endswith("_2")

    used.add(second)
    third = _unique_id(raw, used)
    assert third != base
    assert third != second
    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", third)
    assert len(third[4:]) <= 40
    assert third.endswith("_3")


def test_deterministic_unique_id_truncates_long_component_id():
    generated = _unique_id("cmp_" + "x" * 60, set())

    assert generated == "cmp_" + "x" * 40
    assert re.fullmatch(r"cmp_[a-z0-9_]{1,40}", generated)
    assert len(generated[4:]) <= 40
