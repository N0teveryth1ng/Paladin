"""Deterministic capacity, cost and security analysis of architecture drafts.

All attribute values live in ``component.attributes`` as strings: the graph
schema is hash-pinned and must not gain first-class simulation fields. The
validation suite reads optional flags such as ``durable``, ``transaction``,
``region``, ``jwt_validation`` and ``read_replicas`` from that same map. These
functions never mutate the supplied draft.
"""

from __future__ import annotations

import logging
import math
import re
from collections import deque
from datetime import datetime, timezone
from typing import Any, Literal

from app.api.models import (
    Bottleneck,
    CostItem,
    CostRequest,
    CostResult,
    NodeLoad,
    SecurityFinding,
    SecurityRequest,
    SecurityResult,
    SimulationEvent,
    SimulationRequest,
    SimulationResult,
    ValidationCheck,
    ValidationSummary,
)
from app.services.pricing_fetcher import (
    ServicePricing,
    get_pricing as get_pricing_catalog,
    get_service_pricing_from,
)
from app.model.component import Component

MONTHLY_HOURS = 730

# capacity_rps, hourly_cost_usd, latency_ms, replicas -- mirrored from the UI.
DEFAULT_ATTRIBUTES: dict[str, dict[str, str]] = {
    "client": {"capacity_rps": "5000", "hourly_cost_usd": "0.00", "latency_ms": "5", "replicas": "1"},
    "api_gateway": {"capacity_rps": "3000", "hourly_cost_usd": "0.08", "latency_ms": "10", "replicas": "1"},
    "load_balancer": {"capacity_rps": "8000", "hourly_cost_usd": "0.12", "latency_ms": "5", "replicas": "1"},
    "service": {"capacity_rps": "1000", "hourly_cost_usd": "0.10", "latency_ms": "25", "replicas": "1"},
    "worker": {"capacity_rps": "3000", "hourly_cost_usd": "0.06", "latency_ms": "40", "replicas": "1"},
    "database": {"capacity_rps": "800", "hourly_cost_usd": "0.25", "latency_ms": "15", "replicas": "1"},
    "cache": {"capacity_rps": "5000", "hourly_cost_usd": "0.12", "latency_ms": "2", "replicas": "1"},
    "message_queue": {"capacity_rps": "4000", "hourly_cost_usd": "0.09", "latency_ms": "8", "replicas": "1"},
    "object_storage": {"capacity_rps": "2000", "hourly_cost_usd": "0.05", "latency_ms": "30", "replicas": "1"},
    "cdn": {"capacity_rps": "10000", "hourly_cost_usd": "0.085", "latency_ms": "3", "replicas": "1"},
    "auth_provider": {"capacity_rps": "1500", "hourly_cost_usd": "0.07", "latency_ms": "20", "replicas": "1"},
    "search_index": {"capacity_rps": "1200", "hourly_cost_usd": "0.18", "latency_ms": "35", "replicas": "1"},
    "scheduler": {"capacity_rps": "300", "hourly_cost_usd": "0.04", "latency_ms": "50", "replicas": "1"},
    "external_service": {"capacity_rps": "1000", "hourly_cost_usd": "0.02", "latency_ms": "80", "replicas": "1"},
    "dns": {"capacity_rps": "100000", "hourly_cost_usd": "0.00", "latency_ms": "5", "replicas": "1"},
    "waf": {"capacity_rps": "10000", "hourly_cost_usd": "0.00", "latency_ms": "5", "replicas": "1"},
    "nat_gateway": {"capacity_rps": "10000", "hourly_cost_usd": "0.045", "latency_ms": "2", "replicas": "1"},
    "vpc_endpoint": {"capacity_rps": "10000", "hourly_cost_usd": "0.01", "latency_ms": "2", "replicas": "1"},
    "serverless_function": {"capacity_rps": "5000", "hourly_cost_usd": "0.00", "latency_ms": "50", "replicas": "1"},
    "container_platform": {"capacity_rps": "3000", "hourly_cost_usd": "0.10", "latency_ms": "20", "replicas": "1"},
    "stream_platform": {"capacity_rps": "5000", "hourly_cost_usd": "0.05", "latency_ms": "10", "replicas": "1"},
    "data_warehouse": {"capacity_rps": "500", "hourly_cost_usd": "0.25", "latency_ms": "200", "replicas": "1"},
    "notification_service": {"capacity_rps": "5000", "hourly_cost_usd": "0.00", "latency_ms": "30", "replicas": "1"},
    "observability": {"capacity_rps": "5000", "hourly_cost_usd": "0.03", "latency_ms": "20", "replicas": "1"},
    "secrets_manager": {"capacity_rps": "5000", "hourly_cost_usd": "0.00", "latency_ms": "10", "replicas": "1"},
    "backup_service": {"capacity_rps": "1000", "hourly_cost_usd": "0.00", "latency_ms": "100", "replicas": "1"},
}

DATA_STORE_TYPES = frozenset({"database", "cache", "object_storage"})
STORAGE_TYPE_ALIASES = frozenset({"object_storage", "storage"})
DIRECT_STORAGE_TYPES = frozenset({"database", *STORAGE_TYPE_ALIASES})
API_TYPES = frozenset({"api_gateway", "service"})
SERVICE_DESTINATIONS = frozenset({"database", "cache", "message_queue", "service"})
INSECURE_PROTOCOLS = frozenset({"http", "tcp", "sql"})
_REPLICAS_PATTERN = re.compile(r"^[0-9]+$")

HIGH_RPS_THRESHOLD = 1000.0
WRITE_RPS_THRESHOLD = 2000.0
HEALTH_WARNING_PENALTY = 3
MAX_HEALTH_WARNING_PENALTY = 15

WAN_LATENCY_PENALTY_MS = 100.0
KINGMAN_EPSILON = 0.01
CONTENTION_UTILIZATION_THRESHOLD = 0.9
CONTENTION_MIN_MULTIPLIER = 10.0
QUEUE_INSTABILITY_CAP_MS = 10_000.0
MAX_BUFFER_SIZE_DEFAULT = 1000.0
MAX_TIME_SERIES_TICKS = 600
MAX_TICK_EVENTS = 200

# Group ids/names such as "grp_us", "US-East" or "eu_west" carry the deployment
# region when the component itself has no explicit region attribute.
_REGION_GROUP_PATTERN = re.compile(
    r"(?<![a-z0-9])(?:us|eu|ap|ca|sa)"
    r"(?:[-_ ]?(?:east|west|north|south|central)\d*)?(?![a-z])"
    r"|(?<![a-z0-9])(?:east|west)(?![a-z])",
    re.IGNORECASE,
)
_REGION_SEPARATOR_PATTERN = re.compile(r"[-_ ]+")
_REGION_INSTANCE_PATTERN = re.compile(r"-\d+$")

# t_s, severity, component_id, connection_id, message
_TickEvent = tuple[
    float, Literal["info", "warning", "error"], str | None, str | None, str
]

TIER_NAMES = {
    1: "Topology & Routing",
    2: "Security & Access",
    3: "Performance & Scaling",
    4: "Data & Consistency",
    5: "Network & Infrastructure",
}
TRUTHY_VALUES = frozenset({"1", "true", "yes", "y", "on", "enabled", "durable", "transactional"})
AUTH_TERMS = ("jwt", "oauth", "bearer", "saml", "oidc", "auth")
WRITE_TERMS = ("write", "create", "update", "insert", "save", "upsert", "mutation")
IMAGE_TERMS = ("image", "thumbnail", "transcode", "media", "video")
IMAGE_PROCESS_TERMS = ("process", "processing", "resize", "render", "transform")
EMAIL_TERMS = ("email", "smtp", "mailer")


def _type_name(component: Component) -> str:
    value: Any = getattr(component, "type", "service")
    return str(getattr(value, "value", value))


def _react_flow_graph(
    components: list[Component], connections: list[Any]
) -> tuple[dict[str, dict[str, str]], list[dict[str, str]]]:
    """Project the draft into React Flow-style nodes and edges.

    React Flow edges only carry ``source`` and ``target`` node IDs. This keeps
    the validator honest: it must resolve both endpoints back to node types
    instead of inspecting isolated component properties.
    """
    nodes = {
        component.id: {
            "id": component.id,
            "type": _type_name(component),
            "name": component.name,
        }
        for component in components
    }
    edges = [
        {
            "id": connection.id,
            "source": connection.from_,
            "target": connection.to,
        }
        for connection in connections
    ]
    return nodes, edges


def find_direct_storage_bypasses(
    nodes: dict[str, dict[str, str]],
    edges: list[dict[str, str]],
) -> list[dict[str, Any]]:
    """Return edges where a client is directly wired to a storage node.

    ``nodes`` is keyed by React Flow node id and every node exposes a ``type``.
    ``edges`` expose ``source`` and ``target`` node ids, exactly as they do on a
    React Flow canvas. The check is driven by the edge relationship; a reversed
    canvas connection is still a bypass.
    """
    matches: list[dict[str, Any]] = []
    for edge in edges:
        source = nodes.get(edge.get("source", ""))
        target = nodes.get(edge.get("target", ""))
        if source is None or target is None:
            continue
        source_type = str(source.get("type", "")).strip().lower()
        target_type = str(target.get("type", "")).strip().lower()
        client_to_storage = (
            source_type == "client" and target_type in DIRECT_STORAGE_TYPES
        )
        storage_to_client = (
            target_type == "client" and source_type in DIRECT_STORAGE_TYPES
        )
        if not (client_to_storage or storage_to_client):
            continue
        matches.append({
            "id": edge.get("id", ""),
            "source": edge.get("source", ""),
            "target": edge.get("target", ""),
            "source_type": source_type,
            "target_type": target_type,
            "object_storage": bool(
                source_type in STORAGE_TYPE_ALIASES
                or target_type in STORAGE_TYPE_ALIASES
            ),
        })
    return matches


def _direct_storage_message(matches: list[dict[str, Any]]) -> str:
    if not matches:
        return "No client connects directly to a database or object store."
    messages: list[str] = []
    for match in matches:
        message = (
            "Client connects directly to Object Storage, bypassing the Upload Service."
            if match["object_storage"]
            else "Client connects directly to Database, bypassing the Upload Service."
        )
        if message not in messages:
            messages.append(message)
    return "; ".join(messages)


def _parse_number(
    raw: Any, *, integer: bool = False, minimum: float = 0.0
) -> float | None:
    """Parse a stored attribute string, or None when it is unusable."""

    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    if integer and not _REPLICAS_PATTERN.fullmatch(text):
        return None
    try:
        value: float | int = int(text) if integer else float(text)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(float(value)) or value < minimum:
        return None
    return float(value)


def effective_attributes(component: Component) -> dict[str, str]:
    """Return simulation attributes, preserving valid stored values.

    Invalid numeric strings are replaced by the per-type default. Validation
    flags and other free-form attributes are carried through unchanged. The
    component is not modified.
    """

    defaults = DEFAULT_ATTRIBUTES.get(_type_name(component), DEFAULT_ATTRIBUTES["service"])
    existing = component.attributes or {}
    result: dict[str, str] = {}
    for key, default in defaults.items():
        integer = key in {"replicas", "latency_ms"}
        minimum = 1 if key == "replicas" else 0
        value = _parse_number(existing.get(key), integer=integer, minimum=minimum)
        if value is None:
            result[key] = default
        elif key == "hourly_cost_usd":
            result[key] = f"{value:.2f}"
        elif integer:
            result[key] = str(int(value))
        elif value.is_integer():
            result[key] = str(int(value))
        else:
            result[key] = str(value)
    for key, value in existing.items():
        if key not in result:
            result[key] = value
    return result


MAX_REPLICAS = 20


def _replicas(attributes: dict[str, str]) -> int:
    value = _parse_number(attributes.get("replicas"), integer=True, minimum=1)
    return min(MAX_REPLICAS, max(1, int(value or 1)))


def _unit_cost(attributes: dict[str, str]) -> float:
    return _parse_number(attributes.get("hourly_cost_usd"), minimum=0) or 0.0


def _latency(attributes: dict[str, str]) -> float:
    return _parse_number(attributes.get("latency_ms"), minimum=0) or 0.0


def _capacity(attributes: dict[str, str]) -> float:
    raw = _parse_number(attributes.get("capacity_rps"), minimum=0) or 0.0
    return max(1.0, raw * _replicas(attributes))


def _enum_text(value: Any) -> str:
    return str(getattr(value, "value", value)).strip().lower()


def _connection_text(connection: Any) -> str:
    parts: list[str] = []
    for key in ("label", "technology", "protocol", "type"):
        value = getattr(connection, key, None)
        if value:
            parts.append(str(value))
    return " ".join(parts).strip().lower()


def _component_text(component: Component) -> str:
    parts: list[str] = []
    for value in (component.name, getattr(component, "technology", None), component.description):
        if value:
            parts.append(str(value))
    parts.extend(effective_attributes(component).values())
    return " ".join(parts).strip().lower()


def _attr_text(attributes: dict[str, str], *keys: str) -> str:
    return " ".join(
        str(attributes.get(key) or "").strip().lower()
        for key in keys
    ).strip()


def _has_truthy_flag(attributes: dict[str, str], *keys: str) -> bool:
    for key in keys:
        raw = attributes.get(key)
        if isinstance(raw, str) and raw.strip().lower() in TRUTHY_VALUES:
            return True
    return False


def _has_text_term(text: str, terms: tuple[str, ...]) -> bool:
    return any(term in text for term in terms)


def _is_durable(attributes: dict[str, str]) -> bool:
    if _has_truthy_flag(attributes, "durable", "persisted", "persistent"):
        return True
    return _has_text_term(
        _attr_text(attributes, "persistence", "durability"),
        ("durable", "persist", "append"),
    )


def _is_transactional(attributes: dict[str, str], connection: Any) -> bool:
    if _has_truthy_flag(attributes, "transaction", "transactions", "transactional", "atomic"):
        return True
    return _has_text_term(_connection_text(connection), ("transaction", "atomic"))


def _requires_transaction(attributes: dict[str, str], connection: Any) -> bool:
    """Only an explicit opt-in makes a write transactional-critical.

    A standard API-to-database write is deliberately treated as safe by
    default; the engine must not invent a critical data-loss risk from a plain
    connection.
    """
    if _has_truthy_flag(attributes, "requires_transaction", "require_transaction"):
        return True
    return _has_text_term(_connection_text(connection), ("requires_transaction",))


def _has_auth_mechanism(
    source: Component, target: Component, connection: Any, auth_providers: list[str]
) -> bool:
    if auth_providers:
        return True
    if _has_text_term(_connection_text(connection), AUTH_TERMS):
        return True
    for component in (source, target):
        attributes = effective_attributes(component)
        if _has_truthy_flag(
            attributes,
            "jwt_validation",
            "validate_jwt",
            "authentication",
            "auth_required",
            "auth",
        ):
            return True
        if _has_text_term(
            _attr_text(
                attributes,
                "jwt_validation",
                "validate_jwt",
                "authentication",
                "auth_mode",
                "auth_provider",
                "auth",
            ),
            AUTH_TERMS,
        ):
            return True
    return False


def _is_slow_process(component: Component) -> bool:
    text = _component_text(component)
    image_processing = (
        _has_text_term(text, IMAGE_TERMS)
        and _has_text_term(text, IMAGE_PROCESS_TERMS)
    )
    return image_processing or _has_text_term(text, EMAIL_TERMS)


def _is_write_connection(connection: Any) -> bool:
    return _has_text_term(_connection_text(connection), WRITE_TERMS)


def _is_sync(connection: Any) -> bool:
    return _enum_text(getattr(connection, "type", None)) == "sync"


def _region(component: Component) -> str | None:
    attributes = effective_attributes(component)
    for key in ("region", "deployment_region", "location"):
        value = attributes.get(key)
        if value and value.strip():
            return value.strip().lower()
    return None


def _group_region(component_id: str, groups: list[Any]) -> str | None:
    """Infer a region from the first region-named group containing a component."""
    for group in groups:
        if component_id not in group.members:
            continue
        for text in (group.name, group.id):
            match = _REGION_GROUP_PATTERN.search(text)
            if match:
                return match.group(0).strip().lower()
    return None


def _canonical_region(value: str | None) -> str | None:
    """Normalize region labels for the simulation WAN check only.

    Bare codes such as ``us`` are deliberately kept as-is; only separator
    style and a trailing numbered instance suffix are folded away.
    """
    if value is None:
        return None
    text = _REGION_SEPARATOR_PATTERN.sub("-", value.strip().lower())
    return _REGION_INSTANCE_PATTERN.sub("", text) or None


def _count_attribute(attributes: dict[str, str], *keys: str) -> int:
    for key in keys:
        value = _parse_number(attributes.get(key), integer=True, minimum=0)
        if value is not None:
            return int(value)
    return 0


def _walk(start: str, adjacency: dict[str, list[str]]) -> set[str]:
    seen: set[str] = set()
    queue = deque([start])
    while queue:
        current = queue.popleft()
        for nxt in adjacency.get(current, []):
            if nxt not in seen:
                seen.add(nxt)
                queue.append(nxt)
    seen.discard(start)
    return seen


def _round2(value: float) -> float:
    return round(float(value), 2)


def _topological_order(
    component_ids: list[str], outgoing: dict[str, list[str]], incoming: dict[str, list[str]]
) -> list[str]:
    indegree = {component_id: len(incoming[component_id]) for component_id in component_ids}
    ready = deque(component_id for component_id in component_ids if indegree[component_id] == 0)
    ordered: list[str] = []
    while ready:
        component_id = ready.popleft()
        ordered.append(component_id)
        for target in outgoing[component_id]:
            indegree[target] -= 1
            if indegree[target] == 0:
                ready.append(target)
    if len(ordered) < len(component_ids):
        seen = set(ordered)
        ordered.extend(component_id for component_id in component_ids if component_id not in seen)
    return ordered


class _ValidationRecorder:
    def __init__(self) -> None:
        self.checks: list[ValidationCheck] = []

    def add(
        self,
        *,
        id: str,
        tier: int,
        rule: str,
        severity: Literal["critical", "warning"],
        title: str,
        passed: bool,
        message: str,
        recommendation: str = "",
        component_ids: list[str] | None = None,
        connection_ids: list[str] | None = None,
    ) -> None:
        self.checks.append(
            ValidationCheck(
                id=id,
                tier=tier,
                tier_name=TIER_NAMES[tier],
                rule=rule,
                severity=severity,
                status="pass" if passed else "fail",
                title=title,
                message=message,
                recommendation=recommendation,
                component_ids=component_ids or [],
                connection_ids=connection_ids or [],
            )
        )


def _validate(
    request: SimulationRequest,
    components: list[Component],
    by_id: dict[str, Component],
    outgoing: dict[str, list[str]],
    incoming: dict[str, list[str]],
    loads: dict[str, NodeLoad],
    bottlenecks: list[Bottleneck],
) -> ValidationSummary:
    """Apply the five-tier principal-architect validation suite."""

    recorder = _ValidationRecorder()
    connections = list(request.current_architecture.connections or [])
    types = {component.id: _type_name(component) for component in components}

    def name(component_id: str) -> str:
        component = by_id.get(component_id)
        return component.name if component is not None else component_id

    apis = [component.id for component in components if types[component.id] in API_TYPES]
    databases = [component.id for component in components if types[component.id] == "database"]
    object_storages = [
        component.id for component in components if types[component.id] == "object_storage"
    ]
    queues = [component.id for component in components if types[component.id] == "message_queue"]
    gateways = [component.id for component in components if types[component.id] == "api_gateway"]
    auth_providers = [
        component.id for component in components if types[component.id] == "auth_provider"
    ]

    # Tier 1 -- topology and routing. Traverse the React Flow-style edge list
    # and resolve both endpoints back to node types; node properties alone are
    # not enough to prove a bypass.
    graph_nodes, graph_edges = _react_flow_graph(components, connections)
    direct_storage = find_direct_storage_bypasses(graph_nodes, graph_edges)
    recorder.add(
        id="1.1",
        tier=1,
        rule="direct_storage_bypass",
        severity="critical",
        title="Direct storage bypass",
        passed=not direct_storage,
        message=_direct_storage_message(direct_storage),
        recommendation="Route client traffic through an API or service layer.",
        component_ids=sorted({
            match["source"] for match in direct_storage
        } | {
            match["target"] for match in direct_storage
        }),
        connection_ids=[match["id"] for match in direct_storage if match["id"]],
    )

    orphaned_queues = [
        queue_id
        for queue_id in queues
        if not any(types.get(node) == "worker" for node in _walk(queue_id, outgoing))
    ]
    recorder.add(
        id="1.2",
        tier=1,
        rule="orphaned_queue",
        severity="critical",
        title="Orphaned message queue",
        passed=not orphaned_queues,
        message=(
            "Every message queue has a downstream worker consumer."
            if not orphaned_queues
            else f"Queue(s) without a downstream worker: {', '.join(name(q) for q in orphaned_queues)}."
        ),
        recommendation="Connect each queue to at least one worker that consumes its messages.",
        component_ids=orphaned_queues,
    )

    dead_ends = [
        api_id
        for api_id in apis
        if not any(types.get(target) in SERVICE_DESTINATIONS for target in outgoing.get(api_id, []))
    ]
    recorder.add(
        id="1.3",
        tier=1,
        rule="api_dead_end",
        severity="critical",
        title="API or service dead end",
        passed=not dead_ends,
        message=(
            "Every API and service has a downstream data or service dependency."
            if not dead_ends
            else f"API/service node(s) without a valid outgoing dependency: {', '.join(name(a) for a in dead_ends)}."
        ),
        recommendation="Connect each API/service to a database, cache, queue or another service.",
        component_ids=dead_ends,
    )

    uncached_storage = [
        storage_id
        for storage_id in object_storages
        if not any(types.get(source) == "cdn" for source in incoming.get(storage_id, []))
        and not _has_truthy_flag(effective_attributes(by_id[storage_id]), "cdn", "cdn_fronting")
    ]
    recorder.add(
        id="1.4",
        tier=1,
        rule="missing_cdn",
        severity="warning",
        title="Missing CDN in front of object storage",
        passed=not uncached_storage,
        message=(
            "Object storage is fronted by a CDN."
            if not uncached_storage
            else f"Object storage without a CDN: {', '.join(name(s) for s in uncached_storage)}."
        ),
        recommendation="Place a CDN in front of object storage serving static content.",
        component_ids=uncached_storage,
    )

    # Tier 2 -- security and access.
    unprotected_databases = [
        connection
        for connection in connections
        if types.get(connection.from_) == "client" and types.get(connection.to) == "database"
    ]
    recorder.add(
        id="2.1",
        tier=2,
        rule="unprotected_database",
        severity="critical",
        title="Unprotected database",
        passed=not unprotected_databases,
        message=(
            "No client has a direct database connection."
            if not unprotected_databases
            else "; ".join(
                f"Client {name(c.from_)!r} reaches database {name(c.to)!r} via {c.id!r}"
                for c in unprotected_databases
            )
        ),
        recommendation="Put an API/service boundary in front of every database.",
        component_ids=sorted({c.from_ for c in unprotected_databases} | {c.to for c in unprotected_databases}),
        connection_ids=[c.id for c in unprotected_databases],
    )

    missing_gateway = len(apis) > 1 and not gateways
    recorder.add(
        id="2.2",
        tier=2,
        rule="missing_api_gateway",
        severity="warning",
        title="Missing API gateway",
        passed=not missing_gateway,
        message=(
            "An API gateway is present or only one API entry point exists."
            if not missing_gateway
            else f"{len(apis)} API/service nodes exist without an API gateway."
        ),
        recommendation="Add an API gateway for centralized routing, rate limiting and TLS termination.",
        component_ids=apis if missing_gateway else [],
    )

    unauthenticated: list[Any] = []
    for connection in connections:
        if types.get(connection.from_) != "client" or types.get(connection.to) not in API_TYPES:
            continue
        source = by_id.get(connection.from_)
        target = by_id.get(connection.to)
        if source is None or target is None:
            continue
        if not _has_auth_mechanism(source, target, connection, auth_providers):
            unauthenticated.append(connection)
    recorder.add(
        id="2.3",
        tier=2,
        rule="missing_auth_layer",
        severity="critical",
        title="No authentication layer",
        passed=not unauthenticated,
        message=(
            "Client-to-API traffic has an authentication mechanism."
            if not unauthenticated
            else "; ".join(
                f"{name(c.from_)!r} calls {name(c.to)!r} via {c.id!r} without auth"
                for c in unauthenticated
            )
        ),
        recommendation="Add an auth provider or set an explicit jwt_validation flag on the API.",
        component_ids=sorted({c.to for c in unauthenticated}),
        connection_ids=[c.id for c in unauthenticated],
    )

    # Tier 3 -- performance and scaling.
    overflows: list[str] = []
    overflow_components: list[str] = []
    for bottleneck in bottlenecks:
        load = loads.get(bottleneck.component_id)
        if load is None:
            continue
        overflow_components.append(bottleneck.component_id)
        overflows.append(
            f"{bottleneck.component_name} current_load {load.load_rps:.2f} RPS exceeds "
            f"max_throughput {load.capacity_rps:.2f} RPS"
        )
    recorder.add(
        id="3.1",
        tier=3,
        rule="throughput_overflow",
        severity="critical",
        title="Throughput overflow",
        passed=not overflows,
        message=(
            "No node exceeds its maximum throughput."
            if not overflows
            else "; ".join(overflows)
        ),
        recommendation="Raise capacity_rps or add replicas to every overflowing node.",
        component_ids=overflow_components,
    )

    backpressure: list[str] = []
    backpressure_components: list[str] = []
    for queue_id in queues:
        consumer_ids = [
            node for node in _walk(queue_id, outgoing) if types.get(node) == "worker"
        ]
        if not consumer_ids:
            continue
        consumption = sum(
            _capacity(effective_attributes(by_id[worker_id])) for worker_id in consumer_ids
        )
        incoming_rps = loads[queue_id].load_rps if queue_id in loads else 0.0
        if incoming_rps > consumption + 1e-6:
            backpressure_components.append(queue_id)
            backpressure.append(
                f"Queue {name(queue_id)!r} receives {incoming_rps:.2f} RPS but its workers "
                f"consume {consumption:.2f} RPS"
            )
    recorder.add(
        id="3.2",
        tier=3,
        rule="queue_backpressure",
        severity="critical",
        title="Queue backpressure",
        passed=not backpressure,
        message=(
            "Queue ingestion stays within worker consumption capacity."
            if not backpressure
            else "; ".join(backpressure)
        ),
        recommendation="Add worker replicas or raise worker capacity_rps to match queue ingress.",
        component_ids=backpressure_components,
    )

    single_replicas = [
        node_id
        for node_id in apis + databases
        if node_id in loads
        and _replicas(effective_attributes(by_id[node_id])) == 1
        and loads[node_id].load_rps >= HIGH_RPS_THRESHOLD
    ]
    recorder.add(
        id="3.3",
        tier=3,
        rule="single_replica_hot_path",
        severity="warning",
        title="Single point of failure on hot path",
        passed=not single_replicas,
        message=(
            "No API or database runs on a single replica at high RPS."
            if not single_replicas
            else "; ".join(
                f"{name(node_id)} has 1 replica at {loads[node_id].load_rps:.2f} RPS"
                for node_id in single_replicas
            )
        ),
        recommendation="Scale hot-path nodes horizontally with multiple replicas.",
        component_ids=single_replicas,
    )

    blocking = [
        connection
        for connection in connections
        if types.get(connection.from_) in API_TYPES
        and connection.to in by_id
        and _is_slow_process(by_id[connection.to])
        and _is_sync(connection)
    ]
    recorder.add(
        id="3.4",
        tier=3,
        rule="synchronous_slow_process",
        severity="warning",
        title="Synchronous slow-process call",
        passed=not blocking,
        message=(
            "Slow processes are separated from request paths by a queue."
            if not blocking
            else "; ".join(
                f"{name(c.from_)!r} calls slow process {name(c.to)!r} via {c.id!r}"
                for c in blocking
            )
        ),
        recommendation="Publish work to a message queue instead of calling image/email work synchronously.",
        component_ids=sorted({c.from_ for c in blocking} | {c.to for c in blocking}),
        connection_ids=[c.id for c in blocking],
    )

    # Tier 4 -- data and consistency.
    saturated: list[str] = []
    saturated_components: list[str] = []
    for database_id in databases:
        attributes = effective_attributes(by_id[database_id])
        explicit_write = _parse_number(
            attributes.get("write_rps") or attributes.get("writes_per_second"), minimum=0
        )
        if explicit_write is not None:
            write_rps = explicit_write
        else:
            writes = [
                connection
                for connection in connections
                if connection.to == database_id and _is_write_connection(connection)
            ]
            write_rps = loads[database_id].load_rps if writes and database_id in loads else 0.0
        has_read_replicas = (
            _count_attribute(attributes, "read_replicas", "replica_reads") > 1
            or _has_truthy_flag(attributes, "read_replicas")
        )
        has_cache = any(types.get(component_id) == "cache" for component_id in by_id)
        if write_rps > WRITE_RPS_THRESHOLD and not (has_read_replicas or has_cache):
            saturated_components.append(database_id)
            saturated.append(
                f"Database {name(database_id)!r} takes {write_rps:.2f} write RPS without "
                "read replicas or a cache"
            )
    recorder.add(
        id="4.1",
        tier=4,
        rule="read_write_imbalance",
        severity="warning",
        title="Read/write imbalance",
        passed=not saturated,
        message=(
            "Database write load is protected by replicas or caching."
            if not saturated
            else "; ".join(saturated)
        ),
        recommendation="Add read replicas or a cache in front of high-write databases.",
        component_ids=saturated_components,
    )

    data_loss: list[str] = []
    data_loss_components: list[str] = []
    data_loss_connections: list[str] = []
    for queue_id in queues:
        if not _is_durable(effective_attributes(by_id[queue_id])):
            data_loss_components.append(queue_id)
            data_loss.append(f"Queue {name(queue_id)!r} has no durable flag")
    for connection in connections:
        if (
            types.get(connection.from_) not in API_TYPES
            or types.get(connection.to) != "database"
            or not _is_write_connection(connection)
        ):
            continue
        source_attributes = effective_attributes(by_id[connection.from_])
        target_attributes = effective_attributes(by_id[connection.to])
        requires_transaction = (
            _requires_transaction(source_attributes, connection)
            or _requires_transaction(target_attributes, connection)
        )
        if requires_transaction and not (
            _is_transactional(source_attributes, connection)
            or _is_transactional(target_attributes, connection)
        ):
            data_loss_components.extend([connection.from_, connection.to])
            data_loss_connections.append(connection.id)
            data_loss.append(
                f"Write {connection.id!r} from {name(connection.from_)!r} to "
                f"{name(connection.to)!r} requires a transaction but has none"
            )
    recorder.add(
        id="4.2",
        tier=4,
        rule="data_loss_risk",
        severity="critical",
        title="Data loss risk",
        passed=not data_loss,
        message=(
            "Queues are durable and API writes use transactions."
            if not data_loss
            else "; ".join(data_loss)
        ),
        recommendation="Set durable=true on queues and transaction=true on API-to-database writes.",
        component_ids=sorted(set(data_loss_components)),
        connection_ids=data_loss_connections,
    )

    # Tier 5 -- network and infrastructure.
    cross_region: list[str] = []
    cross_region_connections: list[str] = []
    for connection in connections:
        if not _is_sync(connection):
            continue
        source = by_id.get(connection.from_)
        target = by_id.get(connection.to)
        if source is None or target is None:
            continue
        source_region = _region(source)
        target_region = _region(target)
        if source_region and target_region and source_region != target_region:
            cross_region_connections.append(connection.id)
            cross_region.append(
                f"{name(connection.from_)!r} in {source_region} synchronously calls "
                f"{name(connection.to)!r} in {target_region}"
            )
    recorder.add(
        id="5.1",
        tier=5,
        rule="cross_region_sync_call",
        severity="warning",
        title="Cross-region synchronous call",
        passed=not cross_region,
        message=(
            "No synchronous calls cross region boundaries."
            if not cross_region
            else "; ".join(cross_region)
        ),
        recommendation="Use asynchronous replication or collocate synchronous dependencies in one region.",
        component_ids=sorted({c.from_ for c in connections if c.id in cross_region_connections} | {
            c.to for c in connections if c.id in cross_region_connections
        }),
        connection_ids=cross_region_connections,
    )

    client_api_targets: dict[str, set[str]] = {}
    for connection in connections:
        if types.get(connection.from_) == "client" and types.get(connection.to) in API_TYPES:
            client_api_targets.setdefault(connection.to, set()).add(connection.from_)
    unprotected_apis: list[str] = []
    for api_id, sources in client_api_targets.items():
        high_traffic = loads.get(api_id) is not None and loads[api_id].load_rps >= HIGH_RPS_THRESHOLD
        if len(sources) <= 1 and not high_traffic:
            continue
        upstream = _walk(api_id, incoming)
        if not any(types.get(node) == "load_balancer" for node in upstream):
            unprotected_apis.append(api_id)
    recorder.add(
        id="5.2",
        tier=5,
        rule="missing_load_balancer",
        severity="critical",
        title="Missing load balancer",
        passed=not unprotected_apis,
        message=(
            "Client traffic to APIs is balanced or below the single-entry threshold."
            if not unprotected_apis
            else "; ".join(
                f"{name(api_id)!r} receives client traffic from {len(client_api_targets[api_id])} "
                f"client(s) at {loads[api_id].load_rps:.2f} RPS without a load balancer"
                for api_id in unprotected_apis
            )
        ),
        recommendation="Place a load_balancer in front of APIs receiving multiple clients or high traffic.",
        component_ids=unprotected_apis,
    )

    checks = recorder.checks
    critical_checks = [check for check in checks if check.severity == "critical"]
    warning_checks = [check for check in checks if check.severity == "warning"]
    critical_passed = sum(1 for check in critical_checks if check.status == "pass")
    critical_failed = len(critical_checks) - critical_passed
    warning_failed = sum(1 for check in warning_checks if check.status == "fail")
    critical_ratio = (
        100.0 * critical_passed / len(critical_checks) if critical_checks else 100.0
    )
    warning_penalty = min(
        MAX_HEALTH_WARNING_PENALTY, HEALTH_WARNING_PENALTY * warning_failed
    )
    health_score = int(max(0, min(100, round(critical_ratio - warning_penalty))))

    return ValidationSummary(
        health_score=health_score,
        critical_total=len(critical_checks),
        critical_passed=critical_passed,
        critical_failed=critical_failed,
        warning_total=len(warning_checks),
        warning_failed=warning_failed,
        checks=checks,
    )


def simulate(request: SimulationRequest) -> SimulationResult:
    """Run a bounded discrete-time traffic simulation over the draft."""

    draft = request.current_architecture
    components = list(draft.components)
    component_ids = [component.id for component in components]
    by_id = {component.id: component for component in components}
    known = set(component_ids)
    outgoing: dict[str, list[str]] = {component_id: [] for component_id in component_ids}
    incoming: dict[str, list[str]] = {component_id: [] for component_id in component_ids}
    edge_id: dict[tuple[str, str], str] = {}
    for connection in draft.connections:
        source, target = connection.from_, connection.to
        if source in known and target in known:
            outgoing[source].append(target)
            incoming[target].append(source)
            edge_id[(source, target)] = connection.id

    ingress = [component_id for component_id in component_ids if not incoming[component_id]]
    if not ingress:
        ingress = list(component_ids)
    share = request.peak_rps / len(ingress)

    tick_seconds = max(1, math.ceil(request.duration_s / MAX_TIME_SERIES_TICKS))
    ticks = math.ceil(request.duration_s / tick_seconds)
    order = _topological_order(component_ids, outgoing, incoming)
    index = {component_id: position for position, component_id in enumerate(component_ids)}
    count = len(component_ids)

    names = [component.name for component in components]
    kinds = [_type_name(component) for component in components]
    attributes = [effective_attributes(component) for component in components]
    capacities = [_capacity(attributes[i]) for i in range(count)]
    replicas = [_replicas(attributes[i]) for i in range(count)]
    unit_costs = [_unit_cost(attributes[i]) for i in range(count)]
    hourly_costs = [unit_costs[i] * replicas[i] for i in range(count)]
    total_hourly_cost = sum(hourly_costs)
    base_latencies = [_latency(attributes[i]) for i in range(count)]
    is_queue = [kind == "message_queue" for kind in kinds]
    max_buffers = [
        _parse_number(attributes[i].get("max_buffer_size")) or MAX_BUFFER_SIZE_DEFAULT
        for i in range(count)
    ]
    worker_capacities: list[float] = []
    for i, component_id in enumerate(component_ids):
        if not is_queue[i]:
            worker_capacities.append(0.0)
            continue
        drain = sum(
            capacities[index[target]]
            for target in outgoing[component_id]
            if kinds[index[target]] == "worker"
        )
        worker_capacities.append(drain if drain > 0 else capacities[i])

    groups = list(draft.groups or [])
    regions: list[str | None] = []
    for component in components:
        explicit = _region(component)
        raw_region = (
            explicit if explicit is not None else _group_region(component.id, groups)
        )
        regions.append(_canonical_region(raw_region))

    def _region_key(value: str | None) -> str | None:
        if value is None:
            return None
        v = value.strip().lower().replace("_", "-")
        return v or None

    def _is_us_east_eu_west(a: str | None, b: str | None) -> bool:
        ka, kb = _region_key(a), _region_key(b)
        if ka is None or kb is None:
            return False
        def norm(x: str) -> str:
            x = x.replace(" ", "-")
            # normalize common forms like us-east-1, eu-west-1
            if x.startswith("us-east"):
                return "us-east"
            if x.startswith("eu-west"):
                return "eu-west"
            return x
        na, nb = norm(ka), norm(kb)
        return (na == "us-east" and nb == "eu-west") or (na == "eu-west" and nb == "us-east")

    # Per-incoming-edge network latency penalty (ms).
    incoming_network_penalties: list[list[float]] = [[] for _ in range(count)]
    for i, component_id in enumerate(component_ids):
        for source in incoming[component_id]:
            source_region = regions[index[source]]
            target_region = regions[i]
            penalty = 0.0
            if source_region and target_region and source_region != target_region:
                if _is_us_east_eu_west(source_region, target_region):
                    penalty = 70.0
                else:
                    penalty = float(WAN_LATENCY_PENALTY_MS)
            incoming_network_penalties[i].append(penalty)

    # Chaos Engineering: apply failure injections before simulation.
    chaos_events = list(getattr(request, "chaos_events", []) or [])
    killed_by_chaos: set[str] = set()
    chaos_latency_by_node: dict[str, float] = {}
    group_by_id = {g.id: g for g in groups}
    group_members: dict[str, list[str]] = {g.id: list(g.members or []) for g in groups}
    # Also support region name/id targeting for region_outage.
    region_to_components: dict[str, list[str]] = {}
    for i, component_id in enumerate(component_ids):
        r = _region_key(regions[i])
        if r:
            region_to_components.setdefault(r, []).append(component_id)
        # group-based regions
        for g in groups:
            if component_id in (g.members or []):
                gk = _region_key(g.id) or _region_key(g.name)
                if gk:
                    region_to_components.setdefault(gk, []).append(component_id)

    for ev in chaos_events:
        ev_type = str(getattr(ev, "type", "") or "")
        node_id = getattr(ev, "node_id", None)
        region = getattr(ev, "region", None)
        latency_ms = float(getattr(ev, "latency_ms", 0) or 0)
        target = str(node_id or region or "")
        if ev_type == "kill_node" and target:
            if target in known:
                killed_by_chaos.add(target)
            elif target in group_by_id:
                for m in group_members.get(target, []):
                    if m in known:
                        killed_by_chaos.add(m)
        elif ev_type == "network_latency" and target and latency_ms > 0:
            # If target is an edge id, apply to that edge's target node incoming penalty for that source.
            edge_target = None
            edge_source = None
            for (s, t), eid in edge_id.items():
                if eid == target:
                    edge_source, edge_target = s, t
                    break
            if edge_target is not None and edge_source is not None:
                ti = index[edge_target]
                for si_idx, src in enumerate(incoming[edge_target]):
                    if src == edge_source:
                        incoming_network_penalties[ti][si_idx] += latency_ms
            elif target in known:
                chaos_latency_by_node[target] = chaos_latency_by_node.get(target, 0.0) + latency_ms
            elif target in group_by_id:
                for m in group_members.get(target, []):
                    if m in known:
                        chaos_latency_by_node[m] = chaos_latency_by_node.get(m, 0.0) + latency_ms
        elif ev_type == "region_outage" and target:
            # Kill all nodes in targeted region/group/bounding box.
            if target in group_by_id:
                for m in group_members.get(target, []):
                    if m in known:
                        killed_by_chaos.add(m)
            rk = _region_key(target)
            if rk and rk in region_to_components:
                for cid in region_to_components[rk]:
                    killed_by_chaos.add(cid)
            # also match group by name
            for g in groups:
                if _region_key(g.name) == _region_key(target) or g.id == target:
                    for m in (g.members or []):
                        if m in known:
                            killed_by_chaos.add(m)

    for cid in killed_by_chaos:
        if cid in index:
            capacities[index[cid]] = 0.0
    for cid, extra_ms in chaos_latency_by_node.items():
        if cid not in index:
            continue
        ti = index[cid]
        for j in range(len(incoming_network_penalties[ti])):
            incoming_network_penalties[ti][j] += extra_ms
        if not incoming_network_penalties[ti]:
            incoming_network_penalties[ti] = [extra_ms]

    incoming_rps = [0.0] * count
    queue_depth = [0.0] * count
    dropped_requests = [0.0] * count
    total_dropped_requests = 0.0
    max_load = [0.0] * count
    max_latency = [0.0] * count
    max_compute_latency = [0.0] * count
    max_queue_latency = [0.0] * count
    max_network_latency = [0.0] * count
    max_utilization = [0.0] * count
    max_queue_depth = [0.0] * count
    failed_prev: set[str] = set()
    overflow_reported: set[str] = set()
    tick_events: list[_TickEvent] = []
    any_failed_by_capacity = False

    for tick in range(ticks):
        t_s = min(float((tick + 1) * tick_seconds), float(request.duration_s))
        incoming_rps = [0.0] * count
        for component_id in ingress:
            incoming_rps[index[component_id]] += share
        failed_now: set[str] = set()
        for component_id in order:
            i = index[component_id]
            load = incoming_rps[i]
            capacity = capacities[i]
            killed = component_id in killed_by_chaos
            if capacity <= 0:
                utilization = 100.0 if (load > 0 or killed) else 0.0
                failed = load > 0 or killed
            else:
                utilization = min(load / capacity, 100.0)
                failed = utilization > 1.0
            if failed:
                failed_now.add(component_id)
                any_failed_by_capacity = True

            if is_queue[i]:
                depth = max(
                    0.0, queue_depth[i] + (load - worker_capacities[i]) * tick_seconds
                )
                if depth > max_buffers[i]:
                    overflow = depth - max_buffers[i]
                    dropped_requests[i] += overflow
                    total_dropped_requests += overflow
                    if (
                        component_id not in overflow_reported
                        and len(tick_events) < MAX_TICK_EVENTS
                    ):
                        tick_events.append((
                            t_s,
                            "error",
                            component_id,
                            None,
                            f"{names[i]}: DROPPED_REQUESTS - buffer overflow of "
                            f"{overflow:.2f} messages at t={t_s:.0f}s.",
                        ))
                        overflow_reported.add(component_id)
                    depth = max_buffers[i]
                queue_depth[i] = depth

            dropped = 0.0
            if load > capacity:
                dropped = load - capacity
                dropped_requests[i] += dropped * tick_seconds
                total_dropped_requests += dropped * tick_seconds
                forwarded = capacity
            else:
                forwarded = load
            if failed:
                forwarded = 0.0

            compute_ms = float(base_latencies[i])
            queue_ms = 0.0
            if is_queue[i]:
                wc = worker_capacities[i] if worker_capacities[i] > 0 else 0.001
                queue_ms += (queue_depth[i] / wc) * 1000.0
            for src in incoming[component_id]:
                si = index[src]
                if is_queue[si]:
                    swc = worker_capacities[si] if worker_capacities[si] > 0 else 0.001
                    queue_ms += (queue_depth[si] / swc) * 1000.0
            network_ms = max(incoming_network_penalties[i], default=0.0)
            latency = min(compute_ms + queue_ms + network_ms, QUEUE_INSTABILITY_CAP_MS)

            max_load[i] = max(max_load[i], load)
            if latency >= max_latency[i]:
                max_latency[i] = latency
                max_compute_latency[i] = compute_ms
                max_queue_latency[i] = queue_ms
                max_network_latency[i] = network_ms
            max_utilization[i] = max(max_utilization[i], utilization)
            max_queue_depth[i] = max(max_queue_depth[i], queue_depth[i])

            targets = outgoing[component_id]
            if targets and forwarded:
                weights = [max(0.0, capacities[index[t]]) for t in targets]
                total_weight = sum(weights)
                for t_i, target in enumerate(targets):
                    if total_weight > 0:
                        share_target = forwarded * (weights[t_i] / total_weight)
                    else:
                        share_target = forwarded / len(targets)
                    if target in failed_prev:
                        if len(tick_events) < MAX_TICK_EVENTS:
                            tick_events.append((
                                t_s,
                                "error",
                                target,
                                edge_id.get((component_id, target)),
                                f"503 from {names[i]} to {names[index[target]]}: "
                                "target circuit breaker open; request rejected.",
                            ))
                        continue
                    incoming_rps[index[target]] += share_target
        failed_prev = failed_now

    node_loads: list[NodeLoad] = []
    bottlenecks: list[Bottleneck] = []
    events: list[SimulationEvent] = [
        SimulationEvent(
            t_s=0.0,
            severity="info",
            message=(
                f"Simulation started at {request.peak_rps:.2f} RPS for {request.duration_s}s "
                f"across {len(ingress)} ingress component(s)."
            ),
        )
    ]
    for ev in chaos_events:
        ev_type = str(getattr(ev, "type", "") or "")
        target = str(getattr(ev, "node_id", None) or getattr(ev, "region", None) or "")
        if ev_type == "kill_node" and target:
            events.append(SimulationEvent(t_s=0.0, severity="error", component_id=target if target in known else None, message=f"Chaos injected: kill_node on {target}."))
        elif ev_type == "network_latency" and target:
            lms = float(getattr(ev, "latency_ms", 0) or 0)
            events.append(SimulationEvent(t_s=0.0, severity="warning", component_id=target if target in known else None, message=f"Chaos injected: +{lms:.0f}ms network latency on {target}."))
        elif ev_type == "region_outage" and target:
            events.append(SimulationEvent(t_s=0.0, severity="error", message=f"Chaos injected: region_outage on {target}."))
    for i, component_id in enumerate(component_ids):
        load = max_load[i]
        capacity = capacities[i]
        utilization = max_utilization[i]
        bottleneck = utilization > 1.0
        dropped = dropped_requests[i] / request.duration_s
        node_loads.append(
            NodeLoad(
                component_id=component_id,
                name=names[i],
                type=kinds[i],
                load_rps=_round2(load),
                capacity_rps=_round2(capacity),
                utilization=_round2(utilization),
                bottleneck=bottleneck,
                replicas=replicas[i],
                latency_ms=_round2(max_latency[i]),
                compute_latency_ms=_round2(max_compute_latency[i]),
                queue_latency_ms=_round2(max_queue_latency[i]),
                network_latency_ms=_round2(max_network_latency[i]),
                hourly_cost_usd=_round2(hourly_costs[i]),
            )
        )
        if bottleneck:
            name = names[i]
            events.append(
                SimulationEvent(
                    t_s=0.0,
                    severity="error",
                    component_id=component_id,
                    message=(
                        f"{name} received {load:.2f} RPS but its capacity is {capacity:.2f} RPS "
                        f"({utilization * 100:.0f}% utilization); dropped {dropped:.2f} RPS."
                    ),
                )
            )
            if kinds[i] == "database":
                recommendation = (
                    f"Scale {name} (add read replicas or a cache in front of it) and raise "
                    "capacity_rps before accepting this traffic."
                )
            else:
                recommendation = (
                    f"Add replicas or raise capacity_rps on {name}: {replicas[i]} replica(s) "
                    f"currently provide {capacity:.2f} RPS of effective capacity."
                )
            bottlenecks.append(
                Bottleneck(
                    component_id=component_id,
                    component_name=name,
                    utilization=_round2(utilization),
                    dropped_rps=_round2(dropped),
                    recommendation=recommendation,
                )
            )

    load_by_id = {load.component_id: load for load in node_loads}
    validation = _validate(
        request, components, by_id, outgoing, incoming, load_by_id, bottlenecks
    )
    for check in validation.checks:
        if check.status != "fail":
            continue
        events.append(
            SimulationEvent(
                t_s=0.0,
                severity="error" if check.severity == "critical" else "warning",
                component_id=check.component_ids[0] if check.component_ids else None,
                connection_id=check.connection_ids[0] if check.connection_ids else None,
                message=f"[{check.id}] {check.title}: {check.message}",
            )
        )
    for t_s, severity, component_id, connection_id, message in tick_events:
        events.append(
            SimulationEvent(
                t_s=t_s,
                severity=severity,
                component_id=component_id,
                connection_id=connection_id,
                message=message,
            )
        )

    ok = validation.critical_failed == 0 and not any_failed_by_capacity
    events.append(
        SimulationEvent(
            t_s=float(request.duration_s),
            severity="info",
            message=(
                f"Simulation finished: {len(bottlenecks)} bottleneck(s), "
                f"{total_dropped_requests / request.duration_s:.2f} RPS dropped, "
                f"{validation.critical_passed}/{validation.critical_total} critical check(s) passed, "
                f"{validation.warning_failed} warning(s)."
            ),
        )
    )
    return SimulationResult(
        ok=ok,
        peak_rps=request.peak_rps,
        duration_s=request.duration_s,
        total_dropped_rps=_round2(total_dropped_requests / request.duration_s),
        estimated_cost_usd=_round2(total_hourly_cost * request.duration_s / 3600),
        node_loads=node_loads,
        events=events,
        bottlenecks=bottlenecks,
        validation=validation,
        chaos_killed_node_ids=sorted(killed_by_chaos),
    )


# FinOps: live AWS pricing only. No hardcoded production cost matrix.
# If a service price is unavailable, log WARNING and use 0 for that service.
EGRESS_RATE_PER_GB_USD = 0.02  # cross-region egress; keep as explicit network constant
DEFAULT_PAYLOAD_SIZE_KB = 1.0


def _resolved_region(component: Component, groups: list[Any]) -> str | None:
    return _canonical_region(_region(component) or _group_region(component.id, groups))


def _svc_unavailable(svc: ServicePricing, label: str) -> float:
    if svc.available:
        return 0.0
    logging.warning("Live pricing unavailable for %s. Using 0 as fallback.", label)
    return 0.0


def analyze_cost(request: CostRequest) -> CostResult:
    """Estimate FinOps cost using live AWS pricing. Missing service prices become 0 with WARNING."""

    draft = request.current_architecture
    components = list(draft.components)
    groups = list(getattr(draft, "groups", []) or [])
    peak_rps = max(0.0, float(request.peak_rps or 0.0))
    duration_s = max(1, int(request.duration_s or 3600))
    payload_kb = max(0.0, float(request.average_payload_size_kb or DEFAULT_PAYLOAD_SIZE_KB))
    monthly_scale = (MONTHLY_HOURS * 3600.0) / float(duration_s)
    total_requests_monthly = peak_rps * duration_s * monthly_scale
    transferred_gb_monthly = peak_rps * duration_s * payload_kb / 1024.0 / 1024.0 * monthly_scale

    catalog = get_pricing_catalog()

    items: list[CostItem] = []
    compute_monthly_total = 0.0
    storage_monthly_total = 0.0

    for component in components:
        attributes = effective_attributes(component)
        replicas = _replicas(attributes)
        comp_type = _type_name(component)
        tech = str(getattr(component, "technology", "") or attributes.get("technology", "") or "")
        svc = get_service_pricing_from(catalog, comp_type, tech)
        basis = svc.basis_code

        compute_monthly = 0.0
        storage_monthly = 0.0
        unit_cost = 0.0
        effective_replicas = replicas

        if not svc.available:
            logging.warning("Live pricing unavailable for %s. Using 0 as fallback.", basis)

        if comp_type == "cdn":
            # CloudFront: $/GB transfer + $/10k HTTPS requests. No replica multiplier.
            transfer = svc.transfer_gb if svc.available else 0.0
            req10k = svc.request_per_10k if svc.available else 0.0
            compute_monthly = transferred_gb_monthly * transfer + (total_requests_monthly / 10_000.0) * req10k
            unit_cost = transfer
            effective_replicas = 1
            basis = f"{basis} (transfer_gb+https_10k)"

        elif comp_type == "load_balancer":
            # ALB/NLB: hourly + LCU. LCU estimate: max(new_conn/25, active/3000, bytes_GB_hr/1) per hour.
            hourly = svc.hourly_rate if svc.available else 0.0
            lcu = svc.lcu_hourly if svc.available else 0.0
            gb_per_hour = peak_rps * 3600.0 * payload_kb / 1024.0 / 1024.0
            lcu_est = max(peak_rps / 25.0 / 100.0, gb_per_hour / 1.0, 1.0)  # rough, conservative
            compute_monthly = (hourly + lcu * lcu_est) * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            basis = f"{basis} (hourly+lcu)"

        elif comp_type == "message_queue":
            # SQS/Kafka: per-million requests. No replica multiplier.
            per_million = svc.request_per_million if svc.available else 0.0
            compute_monthly = (total_requests_monthly / 1_000_000.0) * per_million
            unit_cost = per_million
            effective_replicas = 1
            basis = f"{basis} (per_million_requests)"

        elif comp_type == "object_storage":
            # S3: storage GB/month + PUT/GET per 1k. No replica multiplier.
            storage_gb = transferred_gb_monthly  # written volume approximation
            storage_monthly = storage_gb * (svc.storage_gb_month if svc.available else 0.0)
            put_cost = (total_requests_monthly / 2.0 / 1000.0) * (svc.put_per_1k if svc.available else 0.0)
            get_cost = (total_requests_monthly / 2.0 / 1000.0) * (svc.get_per_1k if svc.available else 0.0)
            compute_monthly = put_cost + get_cost
            unit_cost = svc.storage_gb_month if svc.available else 0.0
            effective_replicas = 1
            basis = f"{basis} (storage_gb_month+put_get)"

        elif comp_type == "cache":
            # ElastiCache: hourly instance rate.
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            basis = f"{basis} (hourly)"

        elif comp_type == "database":
            # RDS/DynamoDB: hourly instance + storage GB/month + IOPS.
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            storage_gb = max(
                transferred_gb_monthly,
                (_parse_number(attributes.get("queue_depth"), minimum=0) or 0.0) * payload_kb / 1024.0 / 1024.0,
            )
            storage_monthly = storage_gb * (svc.storage_gb_month if svc.available else 0.0)
            iops = _parse_number(attributes.get("iops"), minimum=0) or 0.0
            if svc.iops_monthly and iops > 0:
                storage_monthly += iops * svc.iops_monthly
                basis = f"{basis} (hourly+storage_gb_month+iops)"
            elif svc.request_per_million and "dynamodb" in basis:
                compute_monthly = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
                unit_cost = svc.request_per_million
                basis = f"{basis} (request+storage_gb_month)"
            else:
                basis = f"{basis} (hourly+storage_gb_month)"

        elif comp_type == "dns":
            hourly = svc.hourly_rate if svc.available else 0.0
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            compute_monthly = hourly * MONTHLY_HOURS + req_cost
            unit_cost = hourly
            effective_replicas = 1
            basis = f"{basis} (hosted_zone+queries)"
        elif comp_type == "waf":
            hourly = svc.hourly_rate if svc.available else 0.0
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            compute_monthly = hourly * MONTHLY_HOURS + req_cost
            unit_cost = hourly
            effective_replicas = 1
            basis = f"{basis} (acl+requests)"
        elif comp_type in {"nat_gateway", "vpc_endpoint"}:
            hourly = svc.hourly_rate if svc.available else 0.0
            xfer = (transferred_gb_monthly) * (svc.transfer_gb if svc.available else 0.0)
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas + xfer
            unit_cost = hourly
            basis = f"{basis} (hourly+data_processed_gb)"
        elif comp_type == "serverless_function":
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            dur_cost = (svc.hourly_rate if svc.available else 0.0) * peak_rps * 0.2 * 3600 * monthly_scale / 3600.0  # rough GB-s proxy
            compute_monthly = req_cost + dur_cost
            unit_cost = svc.request_per_million if svc.available else 0.0
            effective_replicas = 1
            basis = f"{basis} (requests+duration)"
        elif comp_type == "container_platform":
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            basis = f"{basis} (fargate_vcpu_mem_hourly)"
        elif comp_type == "stream_platform":
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            basis = f"{basis} (shard_broker_hourly)"
        elif comp_type == "data_warehouse":
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            storage_gb = transferred_gb_monthly
            storage_monthly = storage_gb * (svc.storage_gb_month if svc.available else 0.0)
            unit_cost = hourly
            basis = f"{basis} (hourly+storage_gb_month)"
        elif comp_type == "notification_service":
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            compute_monthly = req_cost
            unit_cost = svc.request_per_million if svc.available else 0.0
            effective_replicas = 1
            basis = f"{basis} (per_million_requests)"
        elif comp_type == "observability":
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            storage_gb = transferred_gb_monthly * 0.1
            storage_monthly = storage_gb * (svc.storage_gb_month if svc.available else 0.0)
            compute_monthly = req_cost
            unit_cost = svc.request_per_million if svc.available else 0.0
            effective_replicas = 1
            basis = f"{basis} (metrics_logs+storage_gb_month)"
        elif comp_type == "secrets_manager":
            hourly = svc.hourly_rate if svc.available else 0.0
            req_cost = (total_requests_monthly / 1_000_000.0) * (svc.request_per_million if svc.available else 0.0)
            compute_monthly = hourly * MONTHLY_HOURS + req_cost
            unit_cost = hourly
            effective_replicas = 1
            basis = f"{basis} (secret_hourly+api_requests)"
        elif comp_type == "backup_service":
            storage_gb = transferred_gb_monthly
            storage_monthly = storage_gb * (svc.storage_gb_month if svc.available else 0.0)
            compute_monthly = 0.0
            unit_cost = svc.storage_gb_month if svc.available else 0.0
            effective_replicas = 1
            basis = f"{basis} (backup_storage_gb_month)"
        else:
            # EC2-backed services/workers/gateways: hourly instance rate * replicas.
            hourly = svc.hourly_rate if svc.available else 0.0
            compute_monthly = hourly * MONTHLY_HOURS * effective_replicas
            unit_cost = hourly
            basis = f"{basis} (hourly)"

        monthly = compute_monthly + storage_monthly
        hourly_total_component = compute_monthly / MONTHLY_HOURS + (storage_monthly / MONTHLY_HOURS if MONTHLY_HOURS else 0.0)

        compute_monthly_total += compute_monthly
        storage_monthly_total += storage_monthly
        items.append(
            CostItem(
                component_id=component.id,
                name=component.name,
                type=comp_type,
                replicas=effective_replicas,
                unit_cost_usd=_round2(unit_cost),
                hourly_cost_usd=_round2(hourly_total_component),
                monthly_cost_usd=_round2(monthly),
                basis=basis,
            )
        )

    # Data egress: cross-region edges charged at $0.02/GB for transferred volume.
    egress_monthly_total = 0.0
    regions_by_id = {c.id: _resolved_region(c, groups) for c in components}
    for connection in list(getattr(draft, "connections", []) or []):
        source_region = regions_by_id.get(getattr(connection, "from_", None))
        target_region = regions_by_id.get(getattr(connection, "to", None))
        if not source_region or not target_region or source_region == target_region:
            continue
        transferred_gb = peak_rps * duration_s * payload_kb / 1024.0 / 1024.0
        egress_monthly_total += transferred_gb * EGRESS_RATE_PER_GB_USD * monthly_scale

    hourly_total = (compute_monthly_total + storage_monthly_total + egress_monthly_total) / MONTHLY_HOURS
    monthly_total = compute_monthly_total + storage_monthly_total + egress_monthly_total

    updated_at = None
    if catalog.updated_at is not None:
        updated_at = datetime.fromtimestamp(catalog.updated_at, tz=timezone.utc).date().isoformat()
    if monthly_total > 10000 and len(components) < 50:
        logging.warning("Cost calculation sanity check failed. Check replica scaling logic.")
    return CostResult(
        hourly_total_usd=_round2(hourly_total),
        monthly_total_usd=_round2(monthly_total),
        compute_monthly_usd=_round2(compute_monthly_total),
        storage_monthly_usd=_round2(storage_monthly_total),
        data_transfer_monthly_usd=_round2(egress_monthly_total),
        total_monthly_bill_usd=_round2(monthly_total),
        pricing_source=catalog.source,
        pricing_updated_at=updated_at,
        items=items,
    )


def _connection_protocol(connection: Any) -> str | None:
    """Prefer an explicit protocol, then fall back to the technology label."""

    value = getattr(connection, "protocol", None)
    if not value:
        attributes = getattr(connection, "attributes", None)
        if isinstance(attributes, dict):
            value = attributes.get("protocol")
    if not value:
        value = getattr(connection, "technology", None)
    if not value:
        return None
    return str(value).strip().lower()


def _is_waf_node(component: Any) -> bool:
    """Heuristic WAF detection: explicit type or name/technology indicates WAF."""
    comp_type = _type_name(component)
    if comp_type == "waf":
        return True
    haystack = " ".join(
        [
            str(getattr(component, "name", "") or ""),
            str(getattr(component, "technology", "") or ""),
            str(getattr(component, "id", "") or ""),
        ]
    ).lower()
    return "web application firewall" in haystack or "waf" in re.split(r"[^a-z0-9]+", haystack)


def analyze_security(request: SecurityRequest) -> SecurityResult:
    """Apply the fixed, explainable security rules to a draft."""

    draft = request.current_architecture
    components = list(draft.components)
    by_id = {component.id: component for component in components}
    types = {component.id: _type_name(component) for component in components}
    connections = list(draft.connections)
    findings: list[SecurityFinding] = []
    critical_connections: set[str] = set()

    for connection in connections:
        target = connection.to
        if types.get(target) not in DATA_STORE_TYPES:
            continue
        protocol = _connection_protocol(connection)
        if protocol is None or protocol in INSECURE_PROTOCOLS:
            critical_connections.add(connection.id)
            findings.append(
                SecurityFinding(
                    rule="unencrypted_data_store",
                    severity="critical",
                    title="Unencrypted data-store connection",
                    message=(
                        f"Connection {connection.id!r} reaches {target!r} over "
                        f"{protocol or 'an unspecified protocol'}."
                    ),
                    recommendation=(
                        "Use an encrypted transport (TLS/HTTPS) or a dedicated secured "
                        "driver for this data-store connection."
                    ),
                    category="network",
                    component_id=target,
                    connection_id=connection.id,
                )
            )

    for connection in connections:
        source, target = connection.from_, connection.to
        source_type = types.get(source)
        target_type = types.get(target)
        if target_type in {"database", "cache"} and source_type in {"client", "api_gateway"}:
            critical_connections.add(connection.id)
            findings.append(
                SecurityFinding(
                    rule="public_subnet_exposure",
                    severity="critical",
                    title="Public subnet exposure",
                    message="Database/Cache exposed to public internet. Missing intermediate VPC boundary.",
                    recommendation=(
                        "Route traffic through an intermediate service/application tier inside a private subnet "
                        "before reaching the database or cache."
                    ),
                    category="network",
                    component_id=target,
                    connection_id=connection.id,
                )
            )

        if source_type == "client" and target_type in DATA_STORE_TYPES:
            # Avoid duplicate with public_subnet_exposure for client->db/cache.
            if not (target_type in {"database", "cache"}):
                critical_connections.add(connection.id)
                findings.append(
                    SecurityFinding(
                        rule="client_direct_data_store",
                        severity="critical",
                        title="Client can reach data store directly",
                        message=(
                            f"Client {source!r} connects straight to data store {target!r} "
                            f"via {connection.id!r}."
                        ),
                        recommendation=(
                            "Route client traffic through an API gateway and service layer "
                            "instead of exposing the data store."
                        ),
                        category="network",
                        component_id=target,
                        connection_id=connection.id,
                    )
                )

    clients = [component.id for component in components if types[component.id] == "client"]
    gateways = [component.id for component in components if types[component.id] == "api_gateway"]
    if clients and not gateways:
        findings.append(
            SecurityFinding(
                rule="missing_api_gateway",
                severity="warning",
                title="Missing API gateway",
                message=f"Client {clients[0]!r} has no API gateway in front of the system.",
                recommendation="Add an API gateway to centralize auth, rate limiting and TLS termination.",
                category="network",
                component_id=clients[0],
            )
        )

    waf_nodes = [component for component in components if _is_waf_node(component)]
    waf_ids = {component.id for component in waf_nodes}
    for gateway_id in gateways:
        has_waf_in_front = any(
            conn.to == gateway_id and conn.from_ in waf_ids
            for conn in connections
        )
        if not has_waf_in_front:
            findings.append(
                SecurityFinding(
                    rule="missing_waf",
                    severity="critical",
                    title="Missing WAF",
                    message="API Gateway is missing a Web Application Firewall (WAF).",
                    recommendation="Place a WAF in front of the API gateway to filter malicious traffic.",
                    category="network",
                    component_id=gateway_id,
                )
            )

    for connection in connections:
        if types.get(connection.to) != "external_service":
            continue
        protocol = _connection_protocol(connection)
        if protocol is None or protocol == "http":
            critical_connections.add(connection.id)
            findings.append(
                SecurityFinding(
                    rule="plaintext_external_traffic",
                    severity="critical",
                    title="Plaintext external traffic",
                    message=(
                        f"Connection {connection.id!r} calls an external service over "
                        f"{protocol or 'an unspecified protocol'}."
                    ),
                    recommendation="Switch the integration to HTTPS with certificate verification enabled.",
                    category="network",
                    component_id=connection.to,
                    connection_id=connection.id,
                )
            )

    for connection in connections:
        protocol = _connection_protocol(connection)
        tech = str(getattr(connection, "technology", "") or "").strip().lower()
        if protocol in INSECURE_PROTOCOLS and connection.id not in critical_connections and tech not in {"http", "sql", "tcp", "sql/tcp"}:
            findings.append(
                SecurityFinding(
                    rule="unencrypted_service_traffic",
                    severity="warning",
                    title="Unencrypted service traffic",
                    message=(
                        f"Connection {connection.id!r} uses {protocol!r} between "
                        f"{connection.from_!r} and {connection.to!r}."
                    ),
                    recommendation="Use HTTPS, gRPC over TLS or another encrypted transport.",
                    category="network",
                    component_id=connection.to if connection.to in by_id else None,
                    connection_id=connection.id,
                )
            )

    for component in components:
        comp_type = types.get(component.id)
        if comp_type not in {"service", "worker"}:
            continue
        db_targets = {
            conn.to
            for conn in connections
            if conn.from_ == component.id and types.get(conn.to) == "database"
        }
        if len(db_targets) >= 3:
            findings.append(
                SecurityFinding(
                    rule="least_privilege_violation",
                    severity="warning",
                    title="Least privilege violation",
                    message="Service has over-provisioned database access. Ensure IAM roles are scoped to least privilege.",
                    recommendation="Split data access across dedicated services or restrict IAM/database roles to only required databases.",
                    category="access_control",
                    component_id=component.id,
                )
            )

    # Overly Permissive Auth: client connects directly to a service without passing through an api_gateway or auth_provider.
    for connection in connections:
        source_type = types.get(connection.from_)
        target_type = types.get(connection.to)
        if source_type == "client" and target_type == "service":
            findings.append(
                SecurityFinding(
                    rule="overly_permissive_auth",
                    severity="critical",
                    title="Overly permissive auth path",
                    message=(
                        f"Client {connection.from_!r} connects directly to service {connection.to!r} "
                        f"via {connection.id!r} without passing through an API gateway or auth provider."
                    ),
                    recommendation="Route client traffic through an API gateway and auth provider before the service.",
                    category="access_control",
                    component_id=connection.to,
                    connection_id=connection.id,
                )
            )

    # Missing Encryption in Transit: any edge explicitly using http or sql/tcp is critical.
    for connection in connections:
        tech = str(getattr(connection, "technology", "") or "").strip().lower()
        if tech in {"http", "sql", "tcp", "sql/tcp"}:
            if connection.id in critical_connections:
                continue
            critical_connections.add(connection.id)
            findings.append(
                SecurityFinding(
                    rule="missing_encryption_in_transit",
                    severity="critical",
                    title="Missing encryption in transit",
                    message=(
                        f"Connection {connection.id!r} uses insecure technology {tech!r} "
                        f"between {connection.from_!r} and {connection.to!r}."
                    ),
                    recommendation="Use TLS/HTTPS (or an encrypted driver) for this connection.",
                    category="network",
                    component_id=connection.to if connection.to in by_id else None,
                    connection_id=connection.id,
                )
            )

    auth_providers = [
        component.id for component in components if types[component.id] == "auth_provider"
    ]
    protected = [
        component.id
        for component in components
        if types[component.id] in {"api_gateway", "service"}
    ]
    if protected and not auth_providers:
        findings.append(
            SecurityFinding(
                rule="missing_auth_provider",
                severity="critical",
                title="No explicit auth provider",
                message=f"No auth_provider is present for {protected[0]!r}.",
                recommendation="Add an auth_provider and make the gateway/service verify its tokens.",
                category="access_control",
                component_id=protected[0],
            )
        )

    return SecurityResult(
        passed=not any(finding.severity == "critical" for finding in findings),
        findings=findings,
    )
