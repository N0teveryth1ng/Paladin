"""Deterministic normalization for generated and patched architecture requests.

This module is shape-only on purpose. It repairs the systematic mistakes a
free-form model makes (ID prefixes, obvious field aliases, scalar attribute
values) and leaves every other field untouched, so schema validation still
reports the exact node and field that is genuinely invalid.

The sanitizer never mutates its argument: every input is deep-copied first.
"""

from __future__ import annotations

import copy
import re
from typing import Any

_ID_BODY_LIMIT = 40

_COLLECTION_PREFIXES: dict[str, str] = {
    "requirements": "req_",
    "components": "cmp_",
    "connections": "cnx_",
    "groups": "grp_",
    "assumptions": "asm_",
    "flags": "flg_",
}

# A known prefix is normalized to the canonical prefix of the collection that
# currently holds the element. This also covers cross-kind mistakes such as a
# component emitted with a `node_` or `req_` prefix.
_PREFIX_TO_KIND: dict[str, str] = {
    "req_": "requirements",
    "requirement_": "requirements",
    "r_": "requirements",
    "cmp_": "components",
    "comp_": "components",
    "component_": "components",
    "c_": "components",
    "node_": "components",
    "cnx_": "connections",
    "conn_": "connections",
    "connection_": "connections",
    "edge_": "connections",
    "x_": "connections",
    "e_": "connections",
    "grp_": "groups",
    "group_": "groups",
    "g_": "groups",
    "asm_": "assumptions",
    "assumption_": "assumptions",
    "a_": "assumptions",
    "flg_": "flags",
    "flag_": "flags",
    "f_": "flags",
}
_KNOWN_PREFIXES = tuple(sorted(_PREFIX_TO_KIND, key=len, reverse=True))

_CONNECTION_ALIASES: tuple[tuple[str, str], ...] = (
    ("from_id", "from"),
    ("source", "from"),
    ("source_id", "from"),
    ("to_id", "to"),
    ("target", "to"),
    ("target_id", "to"),
)
_REQUIREMENT_ALIASES = ("requirementRefs", "req_refs", "requirement_ids")
_ELEMENT_ALIASES = ("elementRefs", "element_ids")

_TOP_LEVEL_ATTRIBUTE_KEYS = frozenset(
    {
        "capacity_rps",
        "replicas",
        "latency_ms",
        "hourly_cost_usd",
        "protocol",
        "consistency",
        "transaction",
        "durable",
    }
)

_UNSET: Any = object()


def _clean_token(raw: str) -> str:
    """Lowercase and reduce arbitrary text to a safe lowercase identifier."""

    value = re.sub(r"[\s\-]+", "_", raw.strip().lower())
    value = re.sub(r"[^a-z0-9_]", "", value)
    return re.sub(r"_+", "_", value).strip("_")


def _normalize_id(raw: Any, collection: str) -> Any:
    if not isinstance(raw, str):
        return raw
    value = _clean_token(raw)
    canonical = _COLLECTION_PREFIXES[collection]
    body = value
    for prefix in _KNOWN_PREFIXES:
        if value.startswith(prefix):
            body = value[len(prefix) :]
            break
    body = body[:_ID_BODY_LIMIT].rstrip("_") or "generated"
    return canonical + body


def _unique_element_id(raw: Any, collection: str, used: set[str]) -> Any:
    """Canonicalize an ID, adding deterministic suffixes only on collisions."""

    if not isinstance(raw, str):
        return raw
    base = _normalize_id(raw, collection)
    if base not in used:
        used.add(base)
        return base

    canonical = _COLLECTION_PREFIXES[collection]
    body = base[len(canonical) :]
    candidate = base
    suffix_index = 2
    while candidate in used:
        suffix = f"_{suffix_index}"
        shortened = body[: max(0, _ID_BODY_LIMIT - len(suffix))].rstrip("_")
        candidate = canonical + shortened + suffix
        suffix_index += 1
    used.add(candidate)
    return candidate


def _move_alias(item: dict[str, Any], alias: str, canonical: str) -> None:
    """Move an obvious alias to its canonical field; canonical always wins."""

    if alias not in item:
        return
    value = item.pop(alias)
    if canonical not in item:
        item[canonical] = value


def _map_id(value: Any, remap: dict[str, str]) -> Any:
    if isinstance(value, str):
        return remap.get(value, value)
    return value


def _map_refs(value: Any, remap: dict[str, str]) -> Any:
    if isinstance(value, list):
        return [_map_id(item, remap) for item in value]
    return _map_id(value, remap)


def _map_field(item: dict[str, Any], key: str, remap: dict[str, str]) -> None:
    if key in item:
        item[key] = _map_refs(item[key], remap)


def _coerce_attribute_value(value: Any) -> Any:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (str, int, float)):
        return str(value)
    # Non-scalars are left alone so validation reports the exact bad value.
    return value


def _normalize_attributes(component: dict[str, Any]) -> None:
    raw = component.get("attributes")
    had_attributes = isinstance(raw, dict)
    attributes: dict[str, Any] = {}
    if had_attributes:
        for key, value in raw.items():
            if value is None:
                continue
            canonical_key = _clean_token(key) if isinstance(key, str) else key
            attributes[canonical_key] = _coerce_attribute_value(value)

    has_transactions = attributes.pop("has_transactions", _UNSET)
    if has_transactions is not _UNSET and "transaction" not in attributes:
        attributes["transaction"] = has_transactions

    for key in _TOP_LEVEL_ATTRIBUTE_KEYS:
        if key not in component:
            continue
        value = component.pop(key)
        if value is None:
            continue
        if key not in attributes:
            attributes[key] = _coerce_attribute_value(value)

    if had_attributes or attributes:
        component["attributes"] = attributes


def _register_remap(old: Any, new: Any, collection: str, remap: dict[str, str]) -> None:
    if not isinstance(old, str) or not isinstance(new, str) or old == new:
        return
    # A duplicate raw ID must keep the first canonical target so references stay
    # attached to the element that was declared first.
    if old in remap:
        return
    remap[old] = new
    cleaned = _clean_token(old)
    if cleaned != old and cleaned not in remap:
        remap[cleaned] = new


def _normalize_element_ids(arch: dict[str, Any], remap: dict[str, str]) -> None:
    """First pass: canonicalize every element ID and build the global remap."""

    used_by_collection: dict[str, set[str]] = {}
    for collection in _COLLECTION_PREFIXES:
        used = used_by_collection.setdefault(collection, set())
        items = arch.get(collection)
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            _move_alias(item, "nodeId", "id")
            _move_alias(item, "elementId", "id")
            if "id" not in item:
                continue
            old = item["id"]
            new = _unique_element_id(old, collection, used)
            _register_remap(old, new, collection, remap)
            item["id"] = new


def _normalize_element_references(arch: dict[str, Any], remap: dict[str, str]) -> None:
    """Second pass: alias and remap every reference using the complete remap."""

    for component in arch.get("components") or []:
        if not isinstance(component, dict):
            continue
        _move_alias(component, "nodeId", "id")
        _move_alias(component, "elementId", "id")
        for alias in _REQUIREMENT_ALIASES:
            _move_alias(component, alias, "requirement_refs")
        _normalize_attributes(component)
        _map_field(component, "id", remap)
        _map_field(component, "requirement_refs", remap)

    for connection in arch.get("connections") or []:
        if not isinstance(connection, dict):
            continue
        _move_alias(connection, "nodeId", "id")
        _move_alias(connection, "elementId", "id")
        for alias in _CONNECTION_ALIASES:
            _move_alias(connection, alias[0], alias[1])
        for alias in _REQUIREMENT_ALIASES:
            _move_alias(connection, alias, "requirement_refs")
        for key in ("id", "from", "to", "requirement_refs"):
            _map_field(connection, key, remap)

    for group in arch.get("groups") or []:
        if not isinstance(group, dict):
            continue
        _move_alias(group, "nodeId", "id")
        _move_alias(group, "elementId", "id")
        _move_alias(group, "components", "members")
        for alias in _REQUIREMENT_ALIASES:
            _move_alias(group, alias, "requirement_refs")
        for key in ("id", "members", "parent_id", "requirement_refs"):
            _map_field(group, key, remap)

    for assumption in arch.get("assumptions") or []:
        if not isinstance(assumption, dict):
            continue
        _move_alias(assumption, "nodeId", "id")
        _move_alias(assumption, "elementId", "id")
        for alias in _ELEMENT_ALIASES:
            _move_alias(assumption, alias, "element_refs")
        for key in ("id", "element_refs"):
            _map_field(assumption, key, remap)

    for flag in arch.get("flags") or []:
        if not isinstance(flag, dict):
            continue
        _move_alias(flag, "nodeId", "id")
        _move_alias(flag, "elementId", "id")
        for alias in _REQUIREMENT_ALIASES:
            _move_alias(flag, alias, "requirement_refs")
        _move_alias(flag, "resolvedBy", "resolved_by")
        _move_alias(flag, "resolved_assumption", "resolved_by")
        for key in ("id", "requirement_refs", "resolved_by"):
            _map_field(flag, key, remap)

    for requirement in arch.get("requirements") or []:
        if isinstance(requirement, dict):
            _map_field(requirement, "id", remap)


def _canvas_node_collection(node: dict[str, Any], draft_ids: dict[str, set[str]]) -> str | None:
    data = node.get("data") if isinstance(node.get("data"), dict) else {}
    nested = data.get("node") if isinstance(data.get("node"), dict) else {}
    raw_kind = nested.get("kind") if nested.get("kind") is not None else node.get("type")
    kind = _clean_token(raw_kind) if isinstance(raw_kind, str) else ""
    if (
        "component" in kind
        or kind in {"node", "cmp"}
        or isinstance(nested.get("component"), dict)
        or isinstance(data.get("component"), dict)
        or isinstance(node.get("component"), dict)
    ):
        return "components"
    if (
        "group" in kind
        or kind in {"region", "grp", "boundary"}
        or isinstance(nested.get("group"), dict)
        or isinstance(data.get("group"), dict)
        or isinstance(node.get("group"), dict)
    ):
        return "groups"
    if "connection" in kind or "edge" in kind or kind in {"cnx"}:
        return "connections"
    node_id = node.get("id")
    if isinstance(node_id, str):
        for collection, ids in draft_ids.items():
            if node_id in ids:
                return collection
    return None


def _normalize_canvas_graph(graph: Any, remap: dict[str, str], arch: dict[str, Any]) -> None:
    if not isinstance(graph, dict):
        return
    draft_ids: dict[str, set[str]] = {}
    for collection in _COLLECTION_PREFIXES:
        items = arch.get(collection)
        if isinstance(items, list):
            draft_ids[collection] = {
                item["id"] for item in items if isinstance(item, dict) and isinstance(item.get("id"), str)
            }

    node_remap: dict[str, str] = {}
    nodes = graph.get("nodes")
    if isinstance(nodes, list):
        for node in nodes:
            if not isinstance(node, dict):
                continue
            _move_alias(node, "nodeId", "id")
            _move_alias(node, "elementId", "id")
            collection = _canvas_node_collection(node, draft_ids)
            if "id" in node:
                old = node["id"]
                new = _map_id(old, remap)
                if collection is not None:
                    new = _normalize_id(new, collection)
                _register_remap(old, new, "components", node_remap)
                node["id"] = new

    # Canvas node renames participate in the same remap as draft element IDs
    # so that selected_id, chaos events and simulation telemetry follow them.
    remap.update(node_remap)
    combined = remap

    if isinstance(nodes, list):
        for node in nodes:
            if not isinstance(node, dict):
                continue
            data = node.get("data")
            if not isinstance(data, dict):
                continue
            nested = data.get("node")
            if isinstance(nested, dict):
                _move_alias(nested, "nodeId", "id")
                _move_alias(nested, "elementId", "id")
                _map_field(nested, "id", combined)
                _map_field(nested, "members", combined)
                for key in ("component", "group"):
                    embedded = nested.get(key)
                    if isinstance(embedded, dict):
                        _move_alias(embedded, "components", "members")
                        _map_field(embedded, "id", combined)
                        _map_field(embedded, "members", combined)
                        _map_field(embedded, "parent_id", combined)
                        _map_field(embedded, "requirement_refs", combined)
            embedded = data.get("component")
            if isinstance(embedded, dict):
                _map_field(embedded, "id", combined)

    edges = graph.get("edges")
    if isinstance(edges, list):
        for edge in edges:
            if not isinstance(edge, dict):
                continue
            _move_alias(edge, "nodeId", "id")
            _move_alias(edge, "elementId", "id")
            if "id" in edge:
                edge["id"] = _normalize_id(_map_id(edge["id"], combined), "connections")
            for key in ("source", "target"):
                _map_field(edge, key, combined)
            data = edge.get("data")
            if isinstance(data, dict) and isinstance(data.get("edge"), dict):
                nested = data["edge"]
                if "id" in nested:
                    nested["id"] = _normalize_id(_map_id(nested["id"], combined), "connections")
                for key in ("from", "to"):
                    _map_field(nested, key, combined)


def _normalize_simulation_ids(value: Any, remap: dict[str, str]) -> None:
    if not isinstance(value, dict):
        return
    for item in value.get("node_loads") or []:
        if isinstance(item, dict):
            _map_field(item, "component_id", remap)
    for item in value.get("events") or []:
        if isinstance(item, dict):
            _map_field(item, "component_id", remap)
            _map_field(item, "connection_id", remap)
    for item in value.get("bottlenecks") or []:
        if isinstance(item, dict):
            _map_field(item, "component_id", remap)
    validation = value.get("validation")
    if isinstance(validation, dict):
        for check in validation.get("checks") or []:
            if isinstance(check, dict):
                _map_field(check, "component_ids", remap)
                _map_field(check, "connection_ids", remap)
    time_series = value.get("time_series")
    if isinstance(time_series, dict):
        for node in time_series.get("nodes") or []:
            if isinstance(node, dict):
                _map_field(node, "component_id", remap)
    _map_field(value, "chaos_killed_node_ids", remap)


def _normalize_patch_operations(value: Any, remap: dict[str, str]) -> None:
    if not isinstance(value, list):
        return
    for op in value:
        if not isinstance(op, dict):
            continue
        for key, collection in (("id", None),):
            if key in op and isinstance(op[key], str):
                mapped = _map_id(op[key], remap)
                op[key] = mapped
        for embedded_key, collection in (
            ("component", "components"),
            ("connection", "connections"),
            ("group", "groups"),
        ):
            embedded = op.get(embedded_key)
            if not isinstance(embedded, dict):
                continue
            for alias, canonical in _CONNECTION_ALIASES:
                _move_alias(embedded, alias, canonical)
            for field in ("id", "from", "to", "parent_id"):
                _map_field(embedded, field, remap)
            _map_field(embedded, "members", remap)
            _map_field(embedded, "requirement_refs", remap)
        patch = op.get("patch")
        if isinstance(patch, dict):
            for alias, canonical in _CONNECTION_ALIASES:
                _move_alias(patch, alias, canonical)
            for field in ("from", "to", "parent_id"):
                _map_field(patch, field, remap)
            _map_field(patch, "members", remap)
            _map_field(patch, "requirement_refs", remap)
        nested = op.get("operations")
        if isinstance(nested, list):
            _normalize_patch_operations(nested, remap)


def sanitize_request_body(body: Any) -> Any:
    """Return a deep-copied request body with deterministic draft fixes applied."""

    result = copy.deepcopy(body)
    if not isinstance(result, dict):
        return result

    arch = result.get("current_architecture")
    if not isinstance(arch, dict):
        bare_draft = isinstance(result.get("requirements"), list) and isinstance(
            result.get("components"), list
        )
        # A canvas-only assist request still needs its node/edge IDs normalized.
        arch = result if bare_draft else {}

    remap: dict[str, str] = {}
    _normalize_element_ids(arch, remap)
    _normalize_element_references(arch, remap)

    # Canvas renames join the draft remap before every reference is rewritten.
    _normalize_canvas_graph(result.get("canvas_graph"), remap, arch)

    _map_field(result, "selected_id", remap)
    for event in result.get("chaos_events") or []:
        if isinstance(event, dict):
            _map_field(event, "node_id", remap)

    simulation = result.get("simulation")
    if isinstance(simulation, dict):
        _normalize_simulation_ids(simulation, remap)
    _normalize_simulation_ids(result, remap)
    _normalize_patch_operations(result.get("proposed_patch"), remap)
    _normalize_patch_operations(result.get("operations"), remap)
    return result
