import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiRequestError,
  analyzeAll,
  analyzeCost,
  arbitratePatch,
  createUpdateRun,
  getSecurityAnalysis,
  runSimulation,
  sendAssistant,
  startSecurityAnalysis,
} from '../api/client';
import type { ArbitrationResult, AssistantRequest, PatchOperation, SimulationResult } from '../api/types';
import type { ArchitectureDraft } from '../types/architecture.generated';

const DRAFT = {
  title: 'Test',
  summary: '',
  requirements: [{ id: 'req_1', text: 'User can do a thing', kind: 'functional', source: 'inferred' }],
  components: [{
    id: 'cmp_1',
    name: 'Service',
    type: 'service',
    description: 'A service',
    assumed: false,
    requirement_refs: ['req_1'],
    attributes: { capacity_rps: '1000', hourly_cost_usd: '0.10', latency_ms: '25', replicas: '1' },
  }],
  connections: [],
  groups: [],
  assumptions: [],
  flags: [],
} as ArchitectureDraft;

const SIMULATION: SimulationResult = {
  ok: false,
  peak_rps: 1000,
  duration_s: 60,
  total_dropped_rps: 200,
  estimated_cost_usd: 0.01,
  node_loads: [{
    component_id: 'cmp_1',
    name: 'Service',
    type: 'service',
    load_rps: 1200,
    capacity_rps: 1000,
    utilization: 1.2,
    bottleneck: true,
    replicas: 1,
    latency_ms: 25,
    hourly_cost_usd: 0.1,
  }],
  events: [{ t_s: 0, severity: 'error', component_id: 'cmp_1', connection_id: null, message: 'Overloaded' }],
  bottlenecks: [{ component_id: 'cmp_1', component_name: 'Service', utilization: 1.2, dropped_rps: 200, recommendation: 'Add replicas' }],
};

const COST = {
  currency: 'USD',
  monthly_hours: 730,
  hourly_total_usd: 0.1,
  monthly_total_usd: 73,
  items: [{
    component_id: 'cmp_1',
    name: 'Service',
    type: 'service',
    replicas: 1,
    unit_cost_usd: 0.1,
    hourly_cost_usd: 0.1,
    monthly_cost_usd: 73,
    basis: 'component.attributes.hourly_cost_usd x replicas',
  }],
};

const SECURITY = {
  passed: false,
  findings: [{
    rule: 'missing_api_gateway',
    severity: 'warning',
    title: 'Missing API gateway',
    message: 'No gateway',
    recommendation: 'Add one',
    component_id: 'cmp_1',
    connection_id: null,
  }],
};

const UNIFIED = { simulation: SIMULATION, cost: COST, security: SECURITY };

const PATCH = [{
  op: 'update_component',
  id: 'cmp_1',
  patch: { attributes: { replicas: '2' } },
}] as PatchOperation[];

const ARBITRATION = {
  accepted: true,
  error: null,
  violations: [],
  trade_off_summary: {
    performance_improved: true,
    cost_delta_usd: 150,
    security_new_issues: 0,
    description: 'Performance improved. Monthly cost increased by $150.00. No new critical security issues detected.',
  },
  before: UNIFIED,
  after: UNIFIED,
} as ArbitrationResult;

function stubFetch(body: unknown, status = 200) {
  const mock = vi.fn(async (_input: unknown, _init?: RequestInit) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response);
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('analysis client', () => {
  it('posts the simulation request to the local route and parses the result', async () => {
    const fetchMock = stubFetch(SIMULATION);
    const result = await runSimulation(DRAFT, 1500, 30);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8000/api/simulate');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      current_architecture: DRAFT,
      peak_rps: 1500,
      duration_s: 30,
    });
    expect(result).toEqual(SIMULATION);
  });

  it('normalizes bad-prefix drafts at the request boundary without mutating the caller', async () => {
    const caller = {
      ...DRAFT,
      requirements: [{ ...DRAFT.requirements[0], id: 'r_1' }],
      components: [{ ...DRAFT.components[0], id: 'c_service', requirement_refs: ['r_1'] }],
      connections: [{
        id: 'edge_1',
        from: 'c_service',
        to: 'c_service',
        label: 'Self call',
        type: 'sync',
        assumed: false,
        requirement_refs: ['r_1'],
      }],
    } as unknown as ArchitectureDraft;
    const fetchMock = stubFetch(SIMULATION);

    await runSimulation(caller, 1000, 60);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.current_architecture.requirements[0].id).toBe('req_1');
    expect(body.current_architecture.components[0].id).toBe('cmp_service');
    expect(body.current_architecture.components[0].requirement_refs).toEqual(['req_1']);
    expect(body.current_architecture.connections[0]).toMatchObject({
      id: 'cnx_1',
      from: 'cmp_service',
      to: 'cmp_service',
      requirement_refs: ['req_1'],
    });
    expect(caller.components[0].id).toBe('c_service');
    expect((caller.connections?.[0] as any).id).toBe('edge_1');
  });

  it('normalizes bad-prefix update drafts without mutating the caller', async () => {
    const caller = {
      ...DRAFT,
      requirements: [{ ...DRAFT.requirements[0], id: 'r_1' }],
      components: [{ ...DRAFT.components[0], id: 'c_service', requirement_refs: ['r_1'] }],
    } as unknown as ArchitectureDraft;
    const fetchMock = stubFetch({ run_id: 'run_1', state: 'queued', started_at: '', max_run_seconds: 60 });

    await createUpdateRun('Add a cache', caller);

    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/api/updates');
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.current_architecture.requirements[0].id).toBe('req_1');
    expect(body.current_architecture.components[0].id).toBe('cmp_service');
    expect(caller.components[0].id).toBe('c_service');
  });

  it('posts the cost request to the local route and parses the result', async () => {
    const fetchMock = stubFetch(COST);
    const result = await analyzeCost(DRAFT);

    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/api/cost');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      current_architecture: DRAFT,
      peak_rps: 1000,
      duration_s: 3600,
      average_payload_size_kb: 1,
    });
    expect(result).toEqual(COST);
  });

  it('posts one unified analysis request and parses all three results', async () => {
    const fetchMock = stubFetch(UNIFIED);
    const result = await analyzeAll(DRAFT, 1500, 30);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8000/api/analyze-all');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      current_architecture: DRAFT,
      peak_rps: 1500,
      duration_s: 30,
      average_payload_size_kb: 1,
    });
    expect(result).toEqual(UNIFIED);
  });

  it('posts a proposed patch to constitutional arbitration', async () => {
    const fetchMock = stubFetch(ARBITRATION);
    const result = await arbitratePatch(DRAFT, PATCH, 1200, 60);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8000/api/arbitrate-patch');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      current_architecture: DRAFT,
      proposed_patch: PATCH,
      peak_rps: 1200,
      duration_s: 60,
      average_payload_size_kb: 1,
    });
    expect(result).toEqual(ARBITRATION);
  });

  it('starts a security analysis job and polls its status', async () => {
    const started = { job_id: 'job-1', state: 'queued', started_at: '2026-12-02T00:00:00Z', max_wait_seconds: 30 };
    const fetchMock = stubFetch(started);
    const result = await startSecurityAnalysis(DRAFT);

    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/api/security');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ current_architecture: DRAFT });
    expect(result).toEqual(started);

    vi.unstubAllGlobals();
    const status = {
      job_id: 'job-1',
      state: 'succeeded',
      elapsed_ms: 12,
      max_wait_seconds: 30,
      result: SECURITY,
      error: null,
    };
    const pollMock = stubFetch(status);
    const polled = await getSecurityAnalysis('job-1');

    expect(pollMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/api/security/job-1');
    expect(pollMock.mock.calls[0][1]?.method).toBe('GET');
    expect(polled).toEqual(status);
  });

  it('posts the live React Flow canvas snapshot with assistant requests', async () => {
    const canvasGraph = {
      nodes: [{ id: 'cmp_client', type: 'component', data: { node: { id: 'cmp_client' } } }],
      edges: [{ id: 'cnx_1', source: 'cmp_client', target: 'cmp_service' }],
    };
    const fetchMock = stubFetch({ kind: 'chat', reply: 'OK', operations: [] });

    await sendAssistant({ message: 'Is the database on the canvas?', messages: [], canvas_graph: canvasGraph });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8000/api/assist');
    expect(JSON.parse(String(init?.body))).toEqual({
      message: 'Is the database on the canvas?',
      messages: [],
      canvas_graph: canvasGraph,
    });
  });

  it('posts the full simulation time series with assistant requests without mutating the caller', async () => {
    const timeSeries = {
      tick_seconds: 1,
      ticks: 2,
      nodes: [{
        component_id: 'cmp_1',
        name: 'Service',
        load_rps: [1000, 1200],
        latency_ms: [25, 30],
        queue_depth: [0, 2],
      }],
    };
    const simulation: SimulationResult = { ...SIMULATION, time_series: timeSeries };
    const request: AssistantRequest = {
      message: 'Fix the bottlenecks.',
      messages: [],
      simulation,
    };
    const fetchMock = stubFetch({ kind: 'chat', reply: 'OK', operations: [] });

    await sendAssistant(request);

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({
      message: 'Fix the bottlenecks.',
      messages: [],
      simulation: { ...SIMULATION, time_series: timeSeries },
    });
    expect(request.simulation).toBe(simulation);
    expect(request.simulation?.time_series).toEqual(timeSeries);
  });

  it('maps error bodies to ApiRequestError', async () => {
    stubFetch({ error: { code: 'internal_error', message: 'analysis failed' } }, 422);
    await expect(runSimulation(DRAFT, 1000, 60)).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 422,
      message: 'analysis failed',
    });
    await expect(analyzeCost(DRAFT)).rejects.toBeInstanceOf(ApiRequestError);
  });
});
