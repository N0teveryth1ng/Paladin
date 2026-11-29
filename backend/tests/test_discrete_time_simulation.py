"""Focused tests for the bounded discrete-time simulation engine."""

from __future__ import annotations

import math

from app.api.analysis import (
    MAX_TIME_SERIES_TICKS,
    QUEUE_INSTABILITY_CAP_MS,
    WAN_LATENCY_PENALTY_MS,
    _canonical_region,
    simulate,
)
from app.api.models import NodeTimeSeries, SimulationRequest, SimulationResult
from app.model.architecture import ArchitectureDraft
from tests.test_analysis_api import (
    _component,
    _connection,
    _draft,
    _validation_draft,
)


def _series(result: SimulationResult, component_id: str) -> NodeTimeSeries:
    return next(
        node for node in result.time_series.nodes if node.component_id == component_id
    )


def _service_draft(
    *, peak: float, capacity: str = "100", latency_ms: str = "25",
    source_region: str | None = None, target_region: str | None = None,
) -> ArchitectureDraft:
    client_attributes = {"capacity_rps": "10000"}
    api_attributes = {"capacity_rps": capacity, "latency_ms": latency_ms}
    if source_region:
        client_attributes["region"] = source_region
    if target_region:
        api_attributes["region"] = target_region
    return _validation_draft(
        components=[
            _component("cmp_client", "client", "Client", client_attributes),
            _component("cmp_api", "service", "API", api_attributes),
        ],
        connections=[
            _connection("cnx_client_api", "cmp_client", "cmp_api", "HTTPS requests", technology="https")
        ],
    )


def test_sixty_seconds_records_sixty_one_second_ticks_for_every_node() -> None:
    draft, _ = _draft(db_capacity="10")

    result = simulate(SimulationRequest(current_architecture=draft, duration_s=60))

    assert result.time_series.tick_seconds == 1
    assert result.time_series.ticks == 60
    assert [node.component_id for node in result.time_series.nodes] == [
        component.id for component in draft.components
    ]
    for node in result.time_series.nodes:
        assert len(node.load_rps) == 60
        assert len(node.latency_ms) == 60
        assert len(node.queue_depth) == 60
        assert len(node.utilization) == 60
        assert len(node.failed) == 60


def test_queue_buffer_grows_then_clamps_and_reports_dropped_requests() -> None:
    draft = _validation_draft(
        components=[
            _component("cmp_client", "client", "Client", {"capacity_rps": "10000"}),
            _component(
                "cmp_queue",
                "message_queue",
                "Job Queue",
                {"capacity_rps": "10000", "max_buffer_size": "500", "durable": "true"},
            ),
            _component("cmp_worker", "worker", "Worker", {"capacity_rps": "10"}),
        ],
        connections=[
            _connection("cnx_client_queue", "cmp_client", "cmp_queue", "publish jobs", "async", "amqp"),
            _connection("cnx_queue_worker", "cmp_queue", "cmp_worker", "consume jobs", "async", "amqp"),
        ],
    )

    result = simulate(SimulationRequest(current_architecture=draft, peak_rps=100, duration_s=60))

    queue = _series(result, "cmp_queue")
    depths = queue.queue_depth
    assert depths[0] > 0
    assert depths[5] > depths[0]
    assert depths[-1] == 500
    dropped_events = [event for event in result.events if "DROPPED_REQUESTS" in event.message]
    assert len(dropped_events) == 1
    assert "Job Queue" in dropped_events[0].message
    assert "DROPPED_REQUESTS" in dropped_events[0].message
    assert result.total_dropped_rps > 0


def test_kingman_latency_contention_and_instability_cap() -> None:
    normal = simulate(SimulationRequest(
        current_architecture=_service_draft(peak=50), peak_rps=50, duration_s=10
    ))

    expected = round(25 * (1 + 0.5 / 0.51), 2)
    assert next(load for load in normal.node_loads if load.component_id == "cmp_api").latency_ms == expected

    contended = simulate(SimulationRequest(
        current_architecture=_service_draft(peak=95), peak_rps=95, duration_s=10
    ))
    contended_latency = next(
        load for load in contended.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    assert contended_latency >= 10 * 25

    failed = simulate(SimulationRequest(
        current_architecture=_service_draft(peak=150), peak_rps=150, duration_s=10
    ))
    failed_latency = next(
        load for load in failed.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    assert math.isfinite(failed_latency)
    assert failed_latency <= QUEUE_INSTABILITY_CAP_MS
    assert _series(failed, "cmp_api").failed[0] is True


def test_cross_region_edge_adds_wan_penalty_to_target_latency() -> None:
    single_region = simulate(SimulationRequest(
        current_architecture=_service_draft(peak=50), peak_rps=50, duration_s=10
    ))
    cross_region = simulate(SimulationRequest(
        current_architecture=_service_draft(
            peak=50, source_region="us-east-1", target_region="eu-west-1"
        ),
        peak_rps=50,
        duration_s=10,
    ))

    local_latency = next(
        load for load in single_region.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    remote_latency = next(
        load for load in cross_region.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    assert remote_latency - local_latency >= WAN_LATENCY_PENALTY_MS


def test_group_derived_region_applies_wan_penalty_unless_component_has_region() -> None:
    def draft(*, explicit_region: str | None = None) -> ArchitectureDraft:
        data = _service_draft(peak=50, target_region=explicit_region).model_dump(mode="json")
        data["groups"] = [
            {
                "id": "grp_us",
                "name": "US-East",
                "description": "Client region.",
                "members": ["cmp_client"],
                "parent_id": None,
                "requirement_refs": ["req_1"],
                "assumed": False,
                "rationale": None,
            },
            {
                "id": "grp_eu",
                "name": "EU-West",
                "description": "API region.",
                "members": ["cmp_api"],
                "parent_id": None,
                "requirement_refs": ["req_1"],
                "assumed": False,
                "rationale": None,
            },
        ]
        return ArchitectureDraft.model_validate(data)

    grouped = simulate(SimulationRequest(
        current_architecture=draft(), peak_rps=50, duration_s=10
    ))
    overridden = simulate(SimulationRequest(
        current_architecture=draft(explicit_region="us-east"), peak_rps=50, duration_s=10
    ))

    grouped_latency = next(
        load for load in grouped.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    overridden_latency = next(
        load for load in overridden.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    assert grouped_latency - overridden_latency >= WAN_LATENCY_PENALTY_MS


def test_explicit_instance_region_matches_group_label_without_wan_penalty() -> None:
    assert {_canonical_region(value) for value in (
        "us-east-1", "US-East", "us_east"
    )} == {"us-east"}
    assert {_canonical_region(value) for value in (
        "eu-west-1", "EU-West"
    )} == {"eu-west"}
    assert _canonical_region("us") == "us"

    def draft(*, group_name: str) -> ArchitectureDraft:
        data = _service_draft(peak=50, source_region="us-east-1").model_dump(mode="json")
        data["groups"] = [
            {
                "id": "grp_target",
                "name": group_name,
                "description": "Target region.",
                "members": ["cmp_api"],
                "parent_id": None,
                "requirement_refs": ["req_1"],
                "assumed": False,
                "rationale": None,
            }
        ]
        return ArchitectureDraft.model_validate(data)

    same_region = simulate(SimulationRequest(
        current_architecture=draft(group_name="US-East"), peak_rps=50, duration_s=10
    ))
    other_region = simulate(SimulationRequest(
        current_architecture=draft(group_name="EU-West"), peak_rps=50, duration_s=10
    ))

    local_latency = next(
        load for load in same_region.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    remote_latency = next(
        load for load in other_region.node_loads if load.component_id == "cmp_api"
    ).latency_ms
    assert local_latency == round(25 * (1 + 0.5 / 0.51), 2)
    assert remote_latency - local_latency >= WAN_LATENCY_PENALTY_MS


def test_failed_downstream_breaks_the_next_tick_and_emits_503() -> None:
    draft = _validation_draft(
        components=[
            _component(
                "cmp_client", "client", "Client",
                {"capacity_rps": "10000", "jwt_validation": "true"},
            ),
            _component(
                "cmp_api", "service", "API",
                {"capacity_rps": "10000", "jwt_validation": "true", "transaction": "true"},
            ),
            _component("cmp_db", "database", "Database", {"capacity_rps": "10"}),
            _component("cmp_cache", "cache", "Cache", {"capacity_rps": "10000"}),
        ],
        connections=[
            _connection("cnx_client_api", "cmp_client", "cmp_api", "HTTPS + JWT", technology="https"),
            _connection("cnx_api_db", "cmp_api", "cmp_db", "read/write mappings", technology="sql"),
            _connection("cnx_db_cache", "cmp_db", "cmp_cache", "cache fill", technology="tcp"),
        ],
    )

    result = simulate(SimulationRequest(current_architecture=draft, peak_rps=1000, duration_s=10))

    assert _series(result, "cmp_db").failed[0] is True
    assert any(
        "503" in event.message and "API" in event.message and "Database" in event.message
        for event in result.events
        if event.severity == "error"
    )
    event_503 = next(event for event in result.events if "503" in event.message)
    assert event_503.connection_id == "cnx_api_db"
    assert _series(result, "cmp_api").load_rps[1] > 0
    assert _series(result, "cmp_cache").load_rps[1] == 0.0


def test_long_duration_is_bounded_to_the_tick_budget() -> None:
    draft, _ = _draft()

    result = simulate(SimulationRequest(current_architecture=draft, duration_s=86400))

    assert result.time_series.ticks <= MAX_TIME_SERIES_TICKS
    assert result.time_series.tick_seconds > 1
    for node in result.time_series.nodes:
        assert len(node.load_rps) == result.time_series.ticks
        assert len(node.failed) == result.time_series.ticks
