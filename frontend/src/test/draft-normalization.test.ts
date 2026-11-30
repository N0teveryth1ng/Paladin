import { describe, expect, it } from 'vitest';

import {
  normalizeAssistantRequest,
  normalizeDraftAndChaos,
  normalizeDraftForAnalysis,
  validateDraftForAnalysis,
} from '../app/draftNormalization';
import type { AssistantRequest, SimulationResult } from '../api/types';
import type { ArchitectureDraft } from '../types/architecture.generated';

function draftWithShapeErrors(): ArchitectureDraft {
  return {
    title: 'Shape errors',
    summary: 'Generated draft with deterministic shape drift',
    requirements: [
      { id: 'r_1', text: 'Serve traffic', kind: 'functional', source: 'inferred' },
      { id: 'r_2', text: 'Store data', kind: 'functional', source: 'inferred' },
    ],
    components: [
      {
        nodeId: 'c_api',
        name: 'API',
        type: 'service',
        description: 'Handles requests',
        assumed: false,
        requirementRefs: ['r_1'],
        latency_ms: 25,
        attributes: { capacity_rps: 1000, replicas: 2 },
        has_transactions: true,
      },
      {
        id: 'c_db',
        name: 'Database',
        type: 'database',
        description: 'Stores data',
        assumed: false,
        requirement_refs: ['r_2'],
      },
    ],
    connections: [
      {
        id: 'edge_1',
        source_id: 'c_api',
        target_id: 'c_db',
        label: 'Reads',
        type: 'sync',
        assumed: false,
        requirement_refs: ['r_1'],
      },
    ],
    groups: [
      { id: 'g_1', components: ['c_api'], requirementRefs: ['r_1'] },
    ],
    assumptions: [
      { id: 'a_1', elementRefs: ['c_api'] },
    ],
    flags: [
      { id: 'f_1', requirementRefs: ['r_2'], resolvedBy: 'a_1' },
    ],
  } as unknown as ArchitectureDraft;
}

function simulationWithBadIds(): SimulationResult {
  return {
    ok: false,
    peak_rps: 1000,
    duration_s: 60,
    total_dropped_rps: 200,
    estimated_cost_usd: 0.01,
    node_loads: [{
      component_id: 'c_api',
      name: 'API',
      type: 'service',
      load_rps: 1200,
      capacity_rps: 1000,
      utilization: 1.2,
      bottleneck: true,
      replicas: 1,
      latency_ms: 25,
      hourly_cost_usd: 0.1,
    }],
    events: [{ t_s: 0, severity: 'error', component_id: 'c_db', connection_id: 'edge_1', message: 'Overloaded' }],
    bottlenecks: [{ component_id: 'c_api', component_name: 'API', utilization: 1.2, dropped_rps: 200, recommendation: 'Add replicas' }],
    validation: {
      health_score: 50,
      critical_total: 1,
      critical_passed: 0,
      critical_failed: 1,
      warning_total: 0,
      warning_failed: 0,
      checks: [{
        id: 'check_1',
        tier: 1,
        tier_name: 'Capacity',
        rule: 'overload',
        severity: 'critical',
        status: 'fail',
        title: 'Overloaded',
        message: 'Too busy',
        recommendation: 'Add replicas',
        component_ids: ['c_api'],
        connection_ids: ['edge_1'],
      }],
    },
    time_series: {
      tick_seconds: 1,
      ticks: 1,
      nodes: [{
        component_id: 'c_api',
        name: 'API',
        load_rps: [1200],
        latency_ms: [25],
        queue_depth: [2],
      }],
    },
    chaos_killed_node_ids: ['c_db'],
  };
}

describe('shared draft normalization', () => {
  it('repairs prefixes, aliases and scalar attributes without mutating the caller', () => {
    const draft = draftWithShapeErrors();
    const normalized = normalizeDraftForAnalysis(draft);

    expect(normalized.requirements?.map((item) => item.id)).toEqual(['req_1', 'req_2']);
    expect(normalized.components?.map((item) => item.id)).toEqual(['cmp_api', 'cmp_db']);
    expect(normalized.connections?.map((item) => item.id)).toEqual(['cnx_1']);
    expect(normalized.groups?.map((item) => item.id)).toEqual(['grp_1']);
    expect(normalized.assumptions?.map((item) => item.id)).toEqual(['asm_1']);
    expect(normalized.flags?.map((item) => item.id)).toEqual(['flg_1']);

    const api = normalized.components?.[0] as any;
    expect(api.requirement_refs).toEqual(['req_1']);
    expect(api.attributes).toEqual({ capacity_rps: '1000', replicas: '2', latency_ms: '25', transaction: 'true' });
    expect(api.nodeId).toBeUndefined();
    expect(api.requirementRefs).toBeUndefined();
    expect(api.has_transactions).toBeUndefined();
    expect(api.latency_ms).toBeUndefined();

    const connection = normalized.connections?.[0] as any;
    expect(connection.from).toBe('cmp_api');
    expect(connection.to).toBe('cmp_db');
    expect(connection.source_id).toBeUndefined();
    expect(connection.target_id).toBeUndefined();

    expect((normalized.groups?.[0] as any).members).toEqual(['cmp_api']);
    expect((normalized.assumptions?.[0] as any).element_refs).toEqual(['cmp_api']);
    expect((normalized.flags?.[0] as any).resolved_by).toBe('asm_1');
    expect(validateDraftForAnalysis(normalized)).toBeNull();

    expect((draft.components?.[0] as any).nodeId).toBe('c_api');
    expect((draft.components?.[0] as any).requirementRefs).toEqual(['r_1']);
    expect((draft.connections?.[0] as any).id).toBe('edge_1');
    expect(draft.requirements?.[0]?.id).toBe('r_1');
  });

  it('reports the exact node and field for a draft that cannot be repaired', () => {
    const draft = draftWithShapeErrors();
    const normalized = normalizeDraftForAnalysis(draft);
    (normalized.connections?.[0] as any).to = 'cmp_missing';

    expect(validateDraftForAnalysis(normalized)).toBe('Connection "Reads" has invalid target "cmp_missing".');
  });

  it('remaps chaos events with the draft without mutating either input', () => {
    const draft = draftWithShapeErrors();
    const events = [{ type: 'kill_node' as const, node_id: 'c_db' }];
    const normalized = normalizeDraftAndChaos(draft, events);

    expect(normalized.chaosEvents).toEqual([{ type: 'kill_node', node_id: 'cmp_db' }]);
    expect(events[0].node_id).toBe('c_db');
    expect((draft.components?.[1] as any).id).toBe('c_db');
  });

  it('normalizes canvas, selection and simulation IDs together in assistant requests', () => {
    const draft = draftWithShapeErrors();
    const canvasGraph = {
      nodes: [
        { id: 'c_api', type: 'component', data: { node: { id: 'c_api', kind: 'component' } } },
      ],
      edges: [{
        id: 'x_1',
        source: 'c_api',
        target: 'c_db',
        data: { edge: { id: 'x_1', from: 'c_api', to: 'c_db' } },
      }],
    };
    const request: AssistantRequest = {
      message: 'Fix the bottleneck.',
      messages: [],
      current_architecture: draft,
      canvas_graph: canvasGraph,
      selected_id: 'c_api',
      selected_kind: 'component',
      simulation: simulationWithBadIds(),
    };
    const normalized = normalizeAssistantRequest(request);

    const nodes = normalized.canvas_graph?.nodes as any[];
    expect(nodes[0].id).toBe('cmp_api');
    expect(nodes[0].data.node.id).toBe('cmp_api');
    const edges = normalized.canvas_graph?.edges as any[];
    expect(edges[0]).toMatchObject({ id: 'cnx_1', source: 'cmp_api', target: 'cmp_db' });
    expect(edges[0].data.edge).toMatchObject({ id: 'cnx_1', from: 'cmp_api', to: 'cmp_db' });
    expect(normalized.selected_id).toBe('cmp_api');

    const simulation = normalized.simulation as SimulationResult;
    expect(simulation.node_loads[0].component_id).toBe('cmp_api');
    expect(simulation.events[0].component_id).toBe('cmp_db');
    expect(simulation.events[0].connection_id).toBe('cnx_1');
    expect(simulation.bottlenecks[0].component_id).toBe('cmp_api');
    expect(simulation.validation?.checks[0].component_ids).toEqual(['cmp_api']);
    expect(simulation.validation?.checks[0].connection_ids).toEqual(['cnx_1']);
    expect(simulation.time_series?.nodes[0].component_id).toBe('cmp_api');
    expect(simulation.chaos_killed_node_ids).toEqual(['cmp_db']);

    expect(request.selected_id).toBe('c_api');
    expect((canvasGraph.nodes[0] as any).id).toBe('c_api');
    expect((canvasGraph.edges[0] as any).source).toBe('c_api');
    expect((request.simulation as SimulationResult).node_loads[0].component_id).toBe('c_api');
  });
});
