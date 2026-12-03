"""Master Orchestrator with strict constitutional arbitration.

Sub-agents (simulation, cost, security) run in isolation and return structured
results only to this orchestrator. They never call each other.
"""

from __future__ import annotations

import copy
from typing import Any

from app.api.analysis import analyze_cost, analyze_security, simulate
from app.api.models import (
    AnalyzeAllRequest,
    AnalyzeAllResult,
    ArbitrationRequest,
    ArbitrationResult,
    ConstitutionalViolation,
    CostRequest,
    PatchOperation,
    SecurityRequest,
    SimulationRequest,
    TradeOffSummary,
)
from app.model.architecture import ArchitectureDraft

CRITICAL_SECURITY_VIOLATION = (
    "Patch rejected by Constitutional Arbitration: Introduces critical security violation."
)
CRITICAL_RPS_VIOLATION = (
    "Patch rejected by Constitutional Arbitration: Introduces critical capacity violation."
)


def _draft_to_dict(draft: ArchitectureDraft) -> dict[str, Any]:
    return draft.model_dump(by_alias=True, mode="json")


def _apply_patch_operations(draft: ArchitectureDraft, operations: list[PatchOperation]) -> ArchitectureDraft:
    data = _draft_to_dict(draft)
    components = list(data.get("components") or [])
    connections = list(data.get("connections") or [])
    groups = list(data.get("groups") or [])

    def find_idx(items: list[dict[str, Any]], item_id: str | None) -> int:
        if not item_id:
            return -1
        for i, item in enumerate(items):
            if str(item.get("id")) == item_id:
                return i
        return -1

    for op in operations:
        kind = op.op
        if kind == "set_title" and op.name:
            data["title"] = op.name
        elif kind == "set_summary" and op.summary:
            data["summary"] = op.summary
        elif kind == "add_component" and isinstance(op.component, dict):
            components.append(copy.deepcopy(op.component))
        elif kind == "update_component" and op.id:
            idx = find_idx(components, op.id)
            if idx >= 0:
                patch = op.patch if isinstance(op.patch, dict) else {}
                if isinstance(op.component, dict):
                    patch = {**patch, **op.component}
                if isinstance(op.data, dict):
                    patch = {**patch, **op.data}
                merged = {**components[idx], **patch, "id": components[idx].get("id")}
                components[idx] = merged
        elif kind == "update_node" and op.id:
            idx = find_idx(components, op.id)
            if idx >= 0:
                patch = op.data if isinstance(op.data, dict) else (op.patch if isinstance(op.patch, dict) else {})
                # update_node may carry flat attributes/data; merge into attributes where appropriate
                merged = {**components[idx]}
                attrs = dict(merged.get("attributes") or {})
                for k, v in patch.items():
                    if k == "attributes" and isinstance(v, dict):
                        attrs.update({str(ak): str(av) for ak, av in v.items()})
                    elif k in {"name", "type", "technology", "description", "requirement_refs", "assumption_refs"}:
                        merged[k] = v
                    else:
                        attrs[str(k)] = str(v)
                if attrs:
                    merged["attributes"] = attrs
                components[idx] = merged
        elif kind == "remove_component" and op.id:
            components = [c for c in components if str(c.get("id")) != op.id]
            connections = [
                c for c in connections
                if str(c.get("from")) != op.id and str(c.get("to")) != op.id
            ]
            for g in groups:
                members = g.get("members")
                if isinstance(members, list):
                    g["members"] = [m for m in members if str(m) != op.id]
        elif kind == "add_connection" and isinstance(op.connection, dict):
            connections.append(copy.deepcopy(op.connection))
        elif kind == "update_connection" and op.id:
            idx = find_idx(connections, op.id)
            if idx >= 0:
                patch = op.patch if isinstance(op.patch, dict) else {}
                if isinstance(op.connection, dict):
                    patch = {**patch, **op.connection}
                if isinstance(op.data, dict):
                    patch = {**patch, **op.data}
                merged = {**connections[idx], **patch, "id": connections[idx].get("id")}
                connections[idx] = merged
        elif kind == "remove_connection" and op.id:
            connections = [c for c in connections if str(c.get("id")) != op.id]
        elif kind == "add_group" and isinstance(op.group, dict):
            groups.append(copy.deepcopy(op.group))
        elif kind == "update_group" and op.id:
            idx = find_idx(groups, op.id)
            if idx >= 0:
                patch = op.patch if isinstance(op.patch, dict) else {}
                if isinstance(op.group, dict):
                    patch = {**patch, **op.group}
                if isinstance(op.data, dict):
                    patch = {**patch, **op.data}
                merged = {**groups[idx], **patch, "id": groups[idx].get("id")}
                groups[idx] = merged
        elif kind == "remove_group" and op.id:
            groups = [g for g in groups if str(g.get("id")) != op.id]
        elif kind == "bulk" and isinstance(op.operations, list):
            nested: list[PatchOperation] = []
            for raw in op.operations:
                if isinstance(raw, dict):
                    try:
                        nested.append(PatchOperation.model_validate(raw))
                    except Exception:
                        continue
            if nested:
                draft = ArchitectureDraft.model_validate({
                    **data,
                    "components": components,
                    "connections": connections,
                    "groups": groups,
                })
                draft = _apply_patch_operations(draft, nested)
                data = _draft_to_dict(draft)
                components = list(data.get("components") or [])
                connections = list(data.get("connections") or [])
                groups = list(data.get("groups") or [])
        # unknown ops ignored - orchestrator should be defensive but strict at validation

    data["components"] = components
    data["connections"] = connections
    data["groups"] = groups
    return ArchitectureDraft.model_validate(data)


def analyze_all(request: AnalyzeAllRequest) -> AnalyzeAllResult:
    """Run simulation, cost, and security in isolation. No sub-agent calls another."""
    simulation = simulate(
        SimulationRequest(
            current_architecture=request.current_architecture,
            peak_rps=request.peak_rps,
            duration_s=request.duration_s,
            chaos_events=request.chaos_events,
        )
    )
    cost = analyze_cost(
        CostRequest(
            current_architecture=request.current_architecture,
            peak_rps=request.peak_rps,
            duration_s=request.duration_s,
            average_payload_size_kb=request.average_payload_size_kb,
        )
    )
    security = analyze_security(SecurityRequest(current_architecture=request.current_architecture))
    return AnalyzeAllResult(simulation=simulation, cost=cost, security=security)


def _is_public_db_exposure(finding: Any) -> bool:
    rule = str(getattr(finding, "rule", "") or "")
    severity = str(getattr(finding, "severity", "") or "")
    return severity == "critical" and rule in {
        "public_subnet_exposure",
        "client_direct_data_store",
        "unencrypted_data_store",
    }


def evaluate_constitution(result: AnalyzeAllResult) -> list[ConstitutionalViolation]:
    violations: list[ConstitutionalViolation] = []

    # CRITICAL: No database can be exposed to the public internet.
    for finding in result.security.findings:
        rule = str(getattr(finding, "rule", ""))
        severity = str(getattr(finding, "severity", ""))
        if severity == "critical" and rule in {"public_subnet_exposure", "client_direct_data_store"}:
            violations.append(
                ConstitutionalViolation(
                    rule="no_public_database_exposure",
                    severity="critical",
                    message=(
                        "No database can be exposed to the public internet. "
                        f"Security rule '{rule}' reported a critical exposure."
                    ),
                )
            )
            break

    # CRITICAL: The system must handle 100% of the peak RPS without dropping requests.
    dropped = float(getattr(result.simulation, "total_dropped_rps", 0.0) or 0.0)
    if dropped > 0.0:
        violations.append(
            ConstitutionalViolation(
                rule="no_dropped_requests_at_peak",
                severity="critical",
                message=(
                    "The system must handle 100% of the peak RPS without dropping requests. "
                    f"Simulation dropped {dropped:.2f} RPS."
                ),
            )
        )

    return violations


def _tradeoff(before: AnalyzeAllResult, after: AnalyzeAllResult) -> TradeOffSummary:
    before_dropped = float(before.simulation.total_dropped_rps or 0.0)
    after_dropped = float(after.simulation.total_dropped_rps or 0.0)
    performance_improved = after_dropped < before_dropped or (after.simulation.ok and not before.simulation.ok)

    before_cost = float(before.cost.total_monthly_bill_usd or before.cost.monthly_total_usd or 0.0)
    after_cost = float(after.cost.total_monthly_bill_usd or after.cost.monthly_total_usd or 0.0)
    cost_delta_usd = round(after_cost - before_cost, 2)

    before_critical = sum(1 for f in before.security.findings if f.severity == "critical")
    after_critical = sum(1 for f in after.security.findings if f.severity == "critical")
    security_new_issues = max(0, after_critical - before_critical)

    parts: list[str] = []
    parts.append(
        "Performance improved." if performance_improved else "Performance did not improve."
    )
    if cost_delta_usd > 0:
        parts.append(f"Monthly cost increased by ${cost_delta_usd:.2f}.")
    elif cost_delta_usd < 0:
        parts.append(f"Monthly cost decreased by ${abs(cost_delta_usd):.2f}.")
    else:
        parts.append("Monthly cost unchanged.")
    if security_new_issues > 0:
        parts.append(f"{security_new_issues} new critical security issue(s) detected.")
    else:
        parts.append("No new critical security issues detected.")

    return TradeOffSummary(
        performance_improved=performance_improved,
        cost_delta_usd=cost_delta_usd,
        security_new_issues=security_new_issues,
        description=" ".join(parts),
    )


def arbitrate_patch(request: ArbitrationRequest) -> ArbitrationResult:
    """Apply patch to temp graph, re-run isolated engines, check Constitution."""
    before = analyze_all(
        AnalyzeAllRequest(
            current_architecture=request.current_architecture,
            peak_rps=request.peak_rps,
            duration_s=request.duration_s,
            average_payload_size_kb=request.average_payload_size_kb,
            chaos_events=request.chaos_events,
        )
    )

    try:
        temp_draft = _apply_patch_operations(request.current_architecture, request.proposed_patch)
    except Exception as exc:
        return ArbitrationResult(
            accepted=False,
            error=f"Patch rejected by Constitutional Arbitration: Invalid patch ({exc}).",
            violations=[],
            trade_off_summary=None,
            before=before,
            after=None,
        )

    after = analyze_all(
        AnalyzeAllRequest(
            current_architecture=temp_draft,
            peak_rps=request.peak_rps,
            duration_s=request.duration_s,
            average_payload_size_kb=request.average_payload_size_kb,
            chaos_events=request.chaos_events,
        )
    )

    violations = evaluate_constitution(after)
    if violations:
        security_violation = any(v.rule == "no_public_database_exposure" for v in violations)
        error = CRITICAL_SECURITY_VIOLATION if security_violation else CRITICAL_RPS_VIOLATION
        return ArbitrationResult(
            accepted=False,
            error=error,
            violations=violations,
            trade_off_summary=None,
            before=before,
            after=after,
        )

    return ArbitrationResult(
        accepted=True,
        error=None,
        violations=[],
        trade_off_summary=_tradeoff(before, after),
        before=before,
        after=after,
    )
