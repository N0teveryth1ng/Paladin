"""Regression coverage for the shared request-body sanitizer."""

from __future__ import annotations

import copy
import re
from typing import Any

from app.api.draft_sanitizer import sanitize_request_body

LONG_CONNECTION_ID = "cnx_api_dependency_cmp_circuit_breaker_auto_1"
COLLIDING_CONNECTION_ID = "cnx_api_dependency_cmp_circuit_breaker_auto_2"
SHORT_CONNECTION_ID = "cnx_api_dependency_cmp_circuit_breaker_auto"
COLLISION_SUFFIX_ID = "cnx_api_dependency_cmp_circuit_breaker_aut_2"


def _element(
    identifier: str,
    *,
    name: str = "Element",
    description: str = "A design element.",
    **extra: Any,
) -> dict[str, Any]:
    return {
        "id": identifier,
        "name": name,
        "description": description,
        "assumed": False,
        "requirement_refs": ["r_1"],
        **extra,
    }


def _draft() -> dict[str, Any]:
    return {
        "title": "Bad prefixes",
        "summary": "A generated draft with deterministic shape problems.",
        "requirements": [
            {"id": "r_1", "text": "Serve requests", "kind": "functional", "source": "prompt"}
        ],
        "components": [
            _element(
                "c_client",
                name="Client",
                type="client",
                attributes={
                    "Capacity-RPS": 1000,
                    "has_transactions": True,
                    "durable": False,
                    "ignored": None,
                },
                replicas="3",
                protocol="http",
            ),
            _element("node_db", name="Database", type="database", requirementRefs=["r_1"]),
        ],
        "connections": [
            {
                "id": "edge_to_db",
                "from_id": "c_client",
                "target": "node_db",
                "type": "sync",
                "label": "query",
                "assumed": False,
                "requirement_ids": ["r_1"],
            }
        ],
        "groups": [
            {
                "id": "group_backend",
                "name": "Backend",
                "description": "Backend tier",
                "components": ["node_db"],
                "parent_id": None,
                "assumed": False,
                "requirement_refs": ["r_1"],
            }
        ],
        "assumptions": [
            {
                "id": "a_1",
                "text": "Traffic is moderate.",
                "scope": "element",
                "elementRefs": ["edge_to_db", "node_db"],
                "rationale": "No load figure was given.",
            }
        ],
        "flags": [
            {
                "id": "f_1",
                "kind": "underspecified",
                "description": "No retention policy.",
                "severity": "warning",
                "req_refs": ["r_1"],
                "resolved_assumption": "a_1",
            }
        ],
    }


def test_bad_prefixes_and_every_reference_are_remapped() -> None:
    result = sanitize_request_body({"current_architecture": _draft()})
    arch = result["current_architecture"]

    assert [item["id"] for item in arch["requirements"]] == ["req_1"]
    assert [item["id"] for item in arch["components"]] == ["cmp_client", "cmp_db"]
    assert [item["id"] for item in arch["connections"]] == ["cnx_to_db"]
    assert [item["id"] for item in arch["groups"]] == ["grp_backend"]
    assert [item["id"] for item in arch["assumptions"]] == ["asm_1"]
    assert [item["id"] for item in arch["flags"]] == ["flg_1"]

    assert arch["components"][0]["requirement_refs"] == ["req_1"]
    assert arch["components"][1]["requirement_refs"] == ["req_1"]
    connection = arch["connections"][0]
    assert connection["from"] == "cmp_client"
    assert connection["to"] == "cmp_db"
    assert connection["requirement_refs"] == ["req_1"]
    assert arch["groups"][0]["members"] == ["cmp_db"]
    assert arch["assumptions"][0]["element_refs"] == ["cnx_to_db", "cmp_db"]
    flag = arch["flags"][0]
    assert flag["requirement_refs"] == ["req_1"]
    assert flag["resolved_by"] == "asm_1"


def test_attribute_scalars_bools_and_top_level_simulation_keys() -> None:
    result = sanitize_request_body({"current_architecture": _draft()})
    attributes = result["current_architecture"]["components"][0]["attributes"]

    assert attributes == {
        "capacity_rps": "1000",
        "transaction": "true",
        "durable": "false",
        "replicas": "3",
        "protocol": "http",
    }
    component = result["current_architecture"]["components"][0]
    assert "replicas" not in component
    assert "protocol" not in component
    assert "has_transactions" not in attributes
    assert "ignored" not in attributes


def test_alias_fields_are_moved_and_canonical_fields_win() -> None:
    draft = _draft()
    draft["connections"][0].update({"from": "node_db", "source_id": "c_client"})
    draft["groups"][0]["members"] = ["c_client"]
    draft["components"][0]["nodeId"] = "c_client"
    draft["components"][0].pop("id", None)
    body = {
        "current_architecture": draft,
        "canvas_graph": {
            "nodes": [{"nodeId": "c_client", "type": "component", "data": {}}],
            "edges": [],
        },
    }

    result = sanitize_request_body(body)
    arch = result["current_architecture"]
    assert arch["components"][0]["id"] == "cmp_client"
    assert arch["connections"][0]["from"] == "cmp_db"  # canonical field wins, then remaps
    assert "from_id" not in arch["connections"][0]
    assert "source_id" not in arch["connections"][0]
    assert arch["groups"][0]["members"] == ["cmp_client"]
    assert "components" not in arch["groups"][0]
    assert result["canvas_graph"]["nodes"][0]["id"] == "cmp_client"
    assert "nodeId" not in result["canvas_graph"]["nodes"][0]


def test_canvas_graph_node_and_edge_ids_follow_the_draft_remap() -> None:
    body = {
        "current_architecture": _draft(),
        "canvas_graph": {
            "nodes": [
                {
                    "id": "c_client",
                    "type": "component",
                    "data": {
                        "node": {
                            "id": "c_client",
                            "kind": "component",
                            "component": {"id": "c_client", "type": "client"},
                        }
                    },
                },
                {
                    "id": "group_backend",
                    "type": "group",
                    "data": {
                        "node": {
                            "kind": "group",
                            "group": {"id": "group_backend", "members": ["node_db"]},
                        }
                    },
                },
            ],
            "edges": [
                {
                    "id": "edge_to_db",
                    "source": "c_client",
                    "target": "node_db",
                    "data": {"edge": {"id": "edge_to_db", "from": "c_client", "to": "node_db"}},
                }
            ],
        },
    }

    graph = sanitize_request_body(body)["canvas_graph"]
    first, second = graph["nodes"]
    assert first["id"] == "cmp_client"
    assert first["data"]["node"]["id"] == "cmp_client"
    assert first["data"]["node"]["component"]["id"] == "cmp_client"
    assert second["id"] == "grp_backend"
    assert second["data"]["node"]["group"]["id"] == "grp_backend"
    assert second["data"]["node"]["group"]["members"] == ["cmp_db"]
    edge = graph["edges"][0]
    assert edge["id"] == "cnx_to_db"
    assert (edge["source"], edge["target"]) == ("cmp_client", "cmp_db")
    assert edge["data"]["edge"] == {"id": "cnx_to_db", "from": "cmp_client", "to": "cmp_db"}


def test_canvas_only_graph_infers_prefixes_and_renames_selected_id() -> None:
    body = {
        "selected_id": "node_db",
        "canvas_graph": {
            "nodes": [
                {"id": "c_client", "type": "component", "data": {"node": {"kind": "component"}}},
                {"id": "node_db", "type": "component", "data": {"node": {"kind": "component"}}},
                {"id": "g_1", "type": "group", "data": {"node": {"kind": "group"}}},
            ],
            "edges": [{"id": "e_1", "source": "c_client", "target": "node_db"}],
        },
    }

    result = sanitize_request_body(body)
    assert [node["id"] for node in result["canvas_graph"]["nodes"]] == [
        "cmp_client",
        "cmp_db",
        "grp_1",
    ]
    assert result["canvas_graph"]["edges"][0] == {
        "id": "cnx_1",
        "source": "cmp_client",
        "target": "cmp_db",
    }
    assert result["selected_id"] == "cmp_db"


def test_chaos_events_and_simulation_ids_follow_the_remap() -> None:
    body = {
        "current_architecture": _draft(),
        "chaos_events": [{"type": "kill_node", "node_id": "node_db"}],
        "simulation": {
            "node_loads": [{"component_id": "node_db"}],
            "events": [{"component_id": "c_client", "connection_id": "edge_to_db"}],
            "bottlenecks": [{"component_id": "node_db"}],
            "validation": {
                "checks": [{"component_ids": ["node_db"], "connection_ids": ["edge_to_db"]}]
            },
            "time_series": {"nodes": [{"component_id": "node_db"}]},
            "chaos_killed_node_ids": ["node_db"],
        },
    }

    result = sanitize_request_body(body)
    assert result["chaos_events"] == [{"type": "kill_node", "node_id": "cmp_db"}]
    simulation = result["simulation"]
    assert simulation["node_loads"][0]["component_id"] == "cmp_db"
    assert simulation["events"][0]["component_id"] == "cmp_client"
    assert simulation["events"][0]["connection_id"] == "cnx_to_db"
    assert simulation["bottlenecks"][0]["component_id"] == "cmp_db"
    assert simulation["validation"]["checks"][0]["component_ids"] == ["cmp_db"]
    assert simulation["validation"]["checks"][0]["connection_ids"] == ["cnx_to_db"]
    assert simulation["time_series"]["nodes"][0]["component_id"] == "cmp_db"
    assert simulation["chaos_killed_node_ids"] == ["cmp_db"]


def test_bare_architecture_body_is_supported() -> None:
    result = sanitize_request_body(_draft())

    assert result["requirements"][0]["id"] == "req_1"
    assert result["components"][0]["id"] == "cmp_client"
    assert result["connections"][0]["from"] == "cmp_client"


def test_unknown_fields_are_preserved_for_schema_validation() -> None:
    draft = _draft()
    draft["components"][0]["mystery_field"] = {"nested": [1, 2]}
    draft["components"][0]["plain_id"] = "no_known_prefix"

    result = sanitize_request_body({"current_architecture": draft})
    component = result["current_architecture"]["components"][0]
    assert component["mystery_field"] == {"nested": [1, 2]}
    assert component["plain_id"] == "no_known_prefix"


def test_input_is_never_mutated() -> None:
    body = {
        "current_architecture": _draft(),
        "canvas_graph": {
            "nodes": [{"id": "c_client", "type": "component", "data": {}}],
            "edges": [{"id": "e_1", "source": "c_client", "target": "node_db"}],
        },
        "chaos_events": [{"type": "kill_node", "node_id": "node_db"}],
    }
    before = copy.deepcopy(body)

    result = sanitize_request_body(body)

    assert body == before
    assert result is not body
    assert result["current_architecture"] is not body["current_architecture"]
    assert result["canvas_graph"]["nodes"][0] is not body["canvas_graph"]["nodes"][0]


def test_stale_long_connection_id_is_truncated_everywhere() -> None:
    draft = _draft()
    draft["connections"][0]["id"] = LONG_CONNECTION_ID
    draft["assumptions"][0]["elementRefs"] = [LONG_CONNECTION_ID]
    body = {
        "current_architecture": draft,
        "canvas_graph": {
            "nodes": [],
            "edges": [
                {
                    "id": LONG_CONNECTION_ID,
                    "source": "c_client",
                    "target": "node_db",
                    "data": {
                        "edge": {
                            "id": LONG_CONNECTION_ID,
                            "from": "c_client",
                            "to": "node_db",
                        }
                    },
                }
            ],
        },
        "selected_id": LONG_CONNECTION_ID,
        "simulation": {
            "events": [{"component_id": "c_client", "connection_id": LONG_CONNECTION_ID}],
            "validation": {"checks": [{"connection_ids": [LONG_CONNECTION_ID]}]},
        },
    }

    result = sanitize_request_body(body)
    arch = result["current_architecture"]
    connection_id = arch["connections"][0]["id"]
    edge = result["canvas_graph"]["edges"][0]

    assert connection_id == SHORT_CONNECTION_ID
    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", connection_id)
    assert len(connection_id[4:]) <= 40
    assert arch["assumptions"][0]["element_refs"][0] == SHORT_CONNECTION_ID
    assert edge["id"] == SHORT_CONNECTION_ID
    assert edge["data"]["edge"]["id"] == SHORT_CONNECTION_ID
    assert result["selected_id"] == SHORT_CONNECTION_ID
    assert result["simulation"]["events"][0]["connection_id"] == SHORT_CONNECTION_ID
    assert result["simulation"]["validation"]["checks"][0]["connection_ids"] == [
        SHORT_CONNECTION_ID
    ]


def test_colliding_long_connection_ids_get_deterministic_suffixes() -> None:
    draft = _draft()
    draft["connections"][0]["id"] = LONG_CONNECTION_ID
    draft["connections"].append(
        {**draft["connections"][0], "id": COLLIDING_CONNECTION_ID, "label": "query again"}
    )
    draft["assumptions"][0]["elementRefs"] = [LONG_CONNECTION_ID, COLLIDING_CONNECTION_ID]
    body = {
        "current_architecture": draft,
        "canvas_graph": {
            "nodes": [],
            "edges": [
                {"id": LONG_CONNECTION_ID, "source": "c_client", "target": "node_db"},
                {
                    "id": COLLIDING_CONNECTION_ID,
                    "source": "c_client",
                    "target": "node_db",
                    "data": {
                        "edge": {
                            "id": COLLIDING_CONNECTION_ID,
                            "from": "c_client",
                            "to": "node_db",
                        }
                    },
                },
            ],
        },
        "selected_id": COLLIDING_CONNECTION_ID,
        "simulation": {
            "events": [
                {"component_id": "c_client", "connection_id": LONG_CONNECTION_ID},
                {"component_id": "c_client", "connection_id": COLLIDING_CONNECTION_ID},
            ],
            "validation": {
                "checks": [
                    {"connection_ids": [LONG_CONNECTION_ID, COLLIDING_CONNECTION_ID]}
                ]
            },
        },
    }

    result = sanitize_request_body(body)
    arch = result["current_architecture"]
    ids = [item["id"] for item in arch["connections"]]
    edges = result["canvas_graph"]["edges"]

    assert ids == [SHORT_CONNECTION_ID, COLLISION_SUFFIX_ID]
    assert re.fullmatch(r"cnx_[a-z0-9_]{1,40}", ids[1])
    assert len(ids[1][4:]) <= 40
    assert arch["assumptions"][0]["element_refs"] == [SHORT_CONNECTION_ID, COLLISION_SUFFIX_ID]
    assert [edge["id"] for edge in edges] == [SHORT_CONNECTION_ID, COLLISION_SUFFIX_ID]
    assert edges[1]["data"]["edge"]["id"] == COLLISION_SUFFIX_ID
    assert result["selected_id"] == COLLISION_SUFFIX_ID
    assert [
        event["connection_id"] for event in result["simulation"]["events"]
    ] == [SHORT_CONNECTION_ID, COLLISION_SUFFIX_ID]
    assert result["simulation"]["validation"]["checks"][0]["connection_ids"] == [
        SHORT_CONNECTION_ID,
        COLLISION_SUFFIX_ID,
    ]
