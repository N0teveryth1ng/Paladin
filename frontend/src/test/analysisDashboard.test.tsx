import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import App from '../App';
import type { ArchitectureDraft } from '../types/architecture.generated';

const DRAFT = {
  title: 'Small system',
  summary: '',
  requirements: [{ id: 'req_1', text: 'User loads a page', kind: 'functional', source: 'inferred' }],
  components: [
    { id: 'cmp_client', name: 'Client', type: 'client', description: 'Browser', assumed: false, requirement_refs: ['req_1'] },
    { id: 'cmp_service', name: 'Service', type: 'service', description: 'API', assumed: false, requirement_refs: ['req_1'] },
  ],
  connections: [{
    id: 'cnx_1', from: 'cmp_client', to: 'cmp_service', label: 'Request', type: 'sync',
    technology: null, requirement_refs: ['req_1'], assumed: false, rationale: null,
  }],
  groups: [],
  assumptions: [],
  flags: [],
} as ArchitectureDraft;

const SIMULATION = {
  ok: false,
  peak_rps: 1000,
  duration_s: 60,
  total_dropped_rps: 700,
  estimated_cost_usd: 0.02,
  node_loads: [],
  events: [{ t_s: 60, severity: 'info', component_id: null, connection_id: null, message: 'Finished' }],
  bottlenecks: [{
    component_id: 'cmp_service',
    component_name: 'Service',
    utilization: 1.7,
    dropped_rps: 700,
    recommendation: 'Add replicas',
  }],
  validation: {
    health_score: 85,
    critical_total: 9,
    critical_passed: 8,
    critical_failed: 1,
    warning_total: 6,
    warning_failed: 5,
    checks: [
      {
        id: '1.1',
        tier: 1,
        tier_name: 'Topology & Routing',
        rule: 'direct_storage_bypass',
        severity: 'critical',
        status: 'fail',
        title: 'Direct storage bypass',
        message: 'Client cmp_client reaches database cmp_db',
        recommendation: 'Route client traffic through an API or service layer.',
        component_ids: ['cmp_client', 'cmp_db'],
        connection_ids: ['cnx_2'],
      },
      {
        id: '1.4',
        tier: 1,
        tier_name: 'Topology & Routing',
        rule: 'missing_cdn',
        severity: 'warning',
        status: 'fail',
        title: 'Missing CDN in front of object storage',
        message: 'Object storage without a CDN',
        recommendation: 'Place a CDN in front of object storage.',
        component_ids: ['cmp_files'],
        connection_ids: [],
      },
      {
        id: '2.3',
        tier: 2,
        tier_name: 'Security & Access',
        rule: 'missing_auth_layer',
        severity: 'critical',
        status: 'fail',
        title: 'No authentication layer',
        message: 'Client cmp_client calls API cmp_service without auth',
        recommendation: 'Add an auth provider or a JWT validation flag.',
        component_ids: ['cmp_service'],
        connection_ids: ['cnx_1'],
      },
    ],
  },
};

const COST = {
  currency: 'USD',
  monthly_hours: 730,
  hourly_total_usd: 0.1,
  monthly_total_usd: 73,
  compute_monthly_usd: 73,
  storage_monthly_usd: 0,
  data_transfer_monthly_usd: 0,
  total_monthly_bill_usd: 73,
  pricing_source: 'offline',
  pricing_updated_at: null,
  items: [{
    component_id: 'cmp_service',
    name: 'Service',
    type: 'service',
    replicas: 1,
    unit_cost_usd: 0.1,
    hourly_cost_usd: 0.1,
    monthly_cost_usd: 73,
    basis: 'component.attributes.hourly_cost_usd x replicas',
  }],
};

const SECURITY = { passed: true, findings: [] };

function unifiedAnalysis(simulation: unknown = SIMULATION) {
  return { simulation, cost: COST, security: SECURITY };
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function seedWorkspace(
  chatMessages: Array<{ id: string; role: 'user' | 'assistant'; text: string }> = [],
): void {
  localStorage.setItem('paladin.workspace.v1', JSON.stringify({
    version: 1,
    draft: DRAFT,
    positions: {},
    chatMessages,
    chatSessions: [],
    activeChatId: null,
    checkpoints: [],
    theme: 'light',
    sidebarWidth: 400,
  }));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('analysis dashboard', () => {
  it('switches between the canvas and analysis panels', () => {
    seedWorkspace();
    render(<App />);

    expect(screen.getByTestId('canvas')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dashboard-tab-cost'));
    expect(screen.getByTestId('dashboard-panel-cost')).toBeTruthy();
    expect(screen.queryByTestId('canvas')).toBeNull();
    fireEvent.click(screen.getByTestId('dashboard-tab-security'));
    expect(screen.getByTestId('dashboard-panel-security')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dashboard-tab-simulation'));
    expect(screen.getByTestId('dashboard-panel-simulation')).toBeTruthy();
    expect(screen.getByTestId('peak-rps-input')).toHaveValue(1000);
    expect(screen.getByTestId('duration-s-input')).toHaveValue(60);
    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    expect(screen.getByTestId('canvas')).toBeTruthy();
  });

  it('runs a simulation and marks the bottleneck node red on the canvas', async () => {
    seedWorkspace();
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => unifiedAnalysis(),
    }) as Response);
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await waitFor(() => expect(document.querySelectorAll('[data-testid="component-node"]').length).toBe(2));
    fireEvent.click(screen.getByTestId('run-simulation'));

    await waitFor(() => expect(screen.getByTestId('dashboard-panel-simulation')).toBeTruthy());
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/analyze-all$/);
    expect(screen.getByTestId('simulation-summary').textContent).toContain('bottlenecks found');
    expect(screen.getByTestId('fix-bottlenecks')).toBeEnabled();

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(document.querySelector('[data-bottleneck="1"]')).not.toBeNull());
    const node = document.querySelector('[data-component-id="cmp_service"]');
    expect(node?.getAttribute('data-bottleneck')).toBe('1');
    expect(node?.getAttribute('aria-label')).toContain(', bottleneck');
    expect((node as HTMLElement | null)?.style.borderColor).toBe('#ef4444');
    expect((node as HTMLElement | null)?.style.background).toBe('rgba(127, 29, 29, 0.55)');
  });

  it('clears analysis when the document changes', async () => {
    seedWorkspace();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => unifiedAnalysis(),
    }) as Response));
    render(<App />);
    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('simulation-summary')).toBeTruthy());

    fireEvent.click(screen.getByTestId('sidebar-menu-button'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New design' }));
    expect(screen.queryByTestId('simulation-summary')).toBeNull();
    fireEvent.click(screen.getByTestId('dashboard-tab-simulation'));
    expect(screen.getByTestId('dashboard-panel-simulation').textContent).toContain('No simulation has been run');
  });

  it('renders grouped validation failures and the health score', async () => {
    seedWorkspace();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => unifiedAnalysis(),
    }) as Response));
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('simulation-summary')).toBeTruthy());

    expect(screen.getByTestId('health-score').textContent).toBe('85%');
    expect(screen.getByTestId('validation-group-topology').textContent).toContain('Topology failures');
    expect(screen.getByTestId('validation-group-security').textContent).toContain('Security risks');
    expect(screen.getByTestId('validation-group-performance').textContent).toContain('Performance bottlenecks');
    expect(screen.getByTestId('validation-group-data').textContent).toContain('Data risks');
    expect(screen.getByTestId('validation-check-1.1').textContent).toContain('Direct storage bypass');
    expect(screen.getByTestId('validation-check-1.1').textContent).toContain('critical');
    expect(screen.getByTestId('validation-check-1.4').textContent).toContain('warning');
  });

  it('shows one topology issue with the exact direct-storage message', async () => {
    const directStorageSimulation = {
      ...SIMULATION,
      validation: {
        ...SIMULATION.validation,
        health_score: 89,
        critical_failed: 1,
        critical_passed: 8,
        warning_failed: 0,
        checks: [{
          ...SIMULATION.validation.checks[0],
          message: 'Client connects directly to Object Storage, bypassing the Upload Service.',
        }],
      },
    };
    seedWorkspace();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => unifiedAnalysis(directStorageSimulation),
    }) as Response));
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('simulation-summary')).toBeTruthy());

    const topology = screen.getByTestId('validation-group-topology');
    expect(topology.textContent).toContain('1 Issue');
    expect(topology.textContent).not.toContain('Issues');
    expect(topology.textContent).toContain(
      'Client connects directly to Object Storage, bypassing the Upload Service.',
    );
  });

  const PASSING_SIMULATION = {
    ...SIMULATION,
    ok: true,
    total_dropped_rps: 0,
    bottlenecks: [],
    validation: {
      ...SIMULATION.validation,
      health_score: 100,
      critical_total: 9,
      critical_passed: 9,
      critical_failed: 0,
      warning_total: 6,
      warning_failed: 0,
      checks: SIMULATION.validation.checks.map((check) => ({ ...check, status: 'pass' })),
    },
  };

  it('sends the live React Flow nodes and edges with chat requests', async () => {
    seedWorkspace();
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      if (String(input).endsWith('/api/assist')) {
        return jsonResponse({
          kind: 'chat',
          reply: 'Yes, the direct bypass was removed. The system is structurally sound.',
          operations: [],
        });
      }
      return jsonResponse(unifiedAnalysis());
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await waitFor(
      () => expect(document.querySelector('[data-layout-ready="true"]')).not.toBeNull(),
      { timeout: 20000 },
    );
    fireEvent.change(screen.getByTestId('prompt-input'), {
      target: { value: 'Is there a Metadata Database?' },
    });
    fireEvent.click(screen.getByTestId('generate-button'));

    await waitFor(() => expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/assist')),
    ).toBe(true));
    const assistCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/assist'))!;
    const body = JSON.parse(String(assistCall[1]?.body));
    const snapshot = body.canvas_graph as { nodes: Array<{ id: string }>; edges: Array<{ id: string }> };
    expect(snapshot.nodes.map((node) => node.id)).toEqual(['cmp_client', 'cmp_service']);
    expect(snapshot.edges.map((edge) => edge.id)).toEqual(['cnx_1']);
  });

  it('keeps the canvas and a passing simulation in chat context after a run', async () => {
    seedWorkspace();
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      if (String(input).endsWith('/api/assist')) {
        return jsonResponse({
          kind: 'chat',
          reply: 'The simulation health score is 100%. The architecture is structurally sound.',
          operations: [],
        });
      }
      return jsonResponse(unifiedAnalysis(PASSING_SIMULATION));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('simulation-summary')).toBeTruthy());
    fireEvent.change(screen.getByTestId('prompt-input'), {
      target: { value: 'Review the design' },
    });
    fireEvent.click(screen.getByTestId('generate-button'));

    await waitFor(() => expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/assist')),
    ).toBe(true));
    const assistCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/assist'))!;
    const body = JSON.parse(String(assistCall[1]?.body));
    expect(body.simulation.validation.health_score).toBe(100);
    expect(body.canvas_graph.nodes.map((node: { id: string }) => node.id)).toEqual([
      'cmp_client',
      'cmp_service',
    ]);
    expect(body.canvas_graph.edges.map((edge: { id: string }) => edge.id)).toEqual(['cnx_1']);
  });

  const REFACTOR_RESPONSE = {
    kind: 'small_edit',
    reply: 'Added 1 worker for the queue.',
    operations: [
      {
        op: 'add_component',
        component: {
          id: 'cmp_worker_auto_1',
          name: 'Job worker 1',
          type: 'worker',
          technology: 'Celery',
          description: 'Added by graph surgery.',
          attributes: { capacity_rps: '500', hourly_cost_usd: '0.06', latency_ms: '40', replicas: '1' },
          requirement_refs: ['req_1'],
          assumed: true,
          rationale: null,
        },
      },
      {
        op: 'add_connection',
        connection: {
          id: 'cnx_worker_drain',
          from: 'cmp_service',
          to: 'cmp_worker_auto_1',
          label: 'Added queue worker drain',
          type: 'async',
          technology: 'amqp',
          requirement_refs: ['req_1'],
          assumed: true,
          rationale: null,
        },
      },
    ],
    redesign_prompt: null,
  };

  const TRADE_OFF = 'Performance improved. Monthly cost increased by $150.00. No new critical security issues detected.';
  const ACCEPTED_ARBITRATION = {
    accepted: true,
    error: null,
    violations: [],
    trade_off_summary: {
      performance_improved: true,
      cost_delta_usd: 150,
      security_new_issues: 0,
      description: TRADE_OFF,
    },
    before: unifiedAnalysis(),
    after: unifiedAnalysis(PASSING_SIMULATION),
  };
  const REJECTED_ARBITRATION = {
    accepted: false,
    error: 'Patch rejected by Constitutional Arbitration: Introduces critical security violation.',
    violations: [],
    trade_off_summary: null,
    before: unifiedAnalysis(),
    after: unifiedAnalysis(),
  };

  it('arbitrates the refactor patch, applies it, and shows the exact trade-off', async () => {
    seedWorkspace();
    let analyzeCalls = 0;
    let arbitrateCalls = 0;
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/assist')) {
        return {
          ok: true,
          status: 200,
          json: async () => REFACTOR_RESPONSE,
          text: async () => JSON.stringify(REFACTOR_RESPONSE),
        } as Response;
      }
      if (url.endsWith('/api/arbitrate-patch')) {
        arbitrateCalls += 1;
        return { ok: true, status: 200, json: async () => ACCEPTED_ARBITRATION } as Response;
      }
      analyzeCalls += 1;
      return { ok: true, status: 200, json: async () => unifiedAnalysis() } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('fix-bottlenecks')).toBeEnabled());
    fireEvent.click(screen.getByTestId('fix-bottlenecks'));

    await waitFor(() => expect(arbitrateCalls).toBe(1));
    const assistCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/assist'));
    expect(assistCalls).toHaveLength(1);
    const body = JSON.parse(String(assistCalls[0][1]?.body));
    expect(body.simulation.duration_s).toBe(60);
    expect(body.simulation.time_series).toBeUndefined();
    expect(body.message).toBe('Fix the bottlenecks.');
    expect(analyzeCalls).toBe(1);
    await waitFor(() => expect(screen.getByTestId('health-score').textContent).toBe('100%'));
    await waitFor(() => expect(document.querySelector('.chat-messages')?.textContent)
      .toContain(`Patch applied: ${TRADE_OFF}`));
    expect(screen.queryByTestId('analysis-error')).toBeNull();

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(
      document.querySelector('[data-component-id="cmp_worker_auto_1"]'),
    ).not.toBeNull());
  });

  it('keeps the refactor button in a loading state while the Judge decides', async () => {
    seedWorkspace();
    let resolveArbitration: (value: unknown) => void = () => {};
    const pendingArbitration = new Promise((resolve) => { resolveArbitration = resolve; });
    let arbitrateCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/assist')) {
        return {
          ok: true,
          status: 200,
          json: async () => REFACTOR_RESPONSE,
          text: async () => JSON.stringify(REFACTOR_RESPONSE),
        } as Response;
      }
      if (url.endsWith('/api/arbitrate-patch')) {
        arbitrateCalls += 1;
        return { ok: true, status: 200, json: async () => pendingArbitration } as Response;
      }
      return { ok: true, status: 200, json: async () => unifiedAnalysis() } as Response;
    }));
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('fix-bottlenecks')).toBeEnabled());
    fireEvent.click(screen.getByTestId('fix-bottlenecks'));

    await waitFor(() => expect(arbitrateCalls).toBe(1));
    expect(screen.getByTestId('fix-bottlenecks').textContent).toContain('Waiting for Judge');
    expect(screen.getByTestId('fix-bottlenecks').getAttribute('aria-busy')).toBe('true');

    await act(async () => { resolveArbitration(ACCEPTED_ARBITRATION); });
    await waitFor(() => expect(screen.getByTestId('health-score').textContent).toBe('100%'));
  });

  it('rejects an unconstitutional patch without changing the canvas', async () => {
    seedWorkspace();
    let analyzeCalls = 0;
    let arbitrateCalls = 0;
    let assistCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/assist')) {
        assistCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => REFACTOR_RESPONSE,
          text: async () => JSON.stringify(REFACTOR_RESPONSE),
        } as Response;
      }
      if (url.endsWith('/api/arbitrate-patch')) {
        arbitrateCalls += 1;
        return { ok: true, status: 200, json: async () => REJECTED_ARBITRATION } as Response;
      }
      analyzeCalls += 1;
      return { ok: true, status: 200, json: async () => unifiedAnalysis() } as Response;
    }));
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('fix-bottlenecks')).toBeEnabled());
    fireEvent.click(screen.getByTestId('fix-bottlenecks'));

    await waitFor(() => expect(screen.getByTestId('analysis-error').textContent)
      .toContain('Patch rejected by Constitutional Arbitration: Introduces critical security violation.'));
    await waitFor(() => expect(arbitrateCalls).toBe(3));
    expect(assistCalls).toBe(3);
    expect(analyzeCalls).toBe(1);

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(document.querySelector('[data-layout-ready="true"]')).not.toBeNull());
    expect(document.querySelector('[data-component-id="cmp_worker_auto_1"]')).toBeNull();
  });

  it('retries graph surgery up to three times when the bottleneck remains', async () => {
    seedWorkspace();
    let analyzeCalls = 0;
    let arbitrateCalls = 0;
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/assist')) {
        return {
          ok: true,
          status: 200,
          json: async () => REFACTOR_RESPONSE,
          text: async () => JSON.stringify(REFACTOR_RESPONSE),
        } as Response;
      }
      if (url.endsWith('/api/arbitrate-patch')) {
        arbitrateCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...ACCEPTED_ARBITRATION, after: unifiedAnalysis() }),
        } as Response;
      }
      analyzeCalls += 1;
      return { ok: true, status: 200, json: async () => unifiedAnalysis() } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('fix-bottlenecks')).toBeEnabled());
    fireEvent.click(screen.getByTestId('fix-bottlenecks'));

    await waitFor(() => expect(screen.getByText('Something went wrong.')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Toggle error details'));
    await waitFor(() => expect(screen.getByText(/after 3 attempts/)).toBeTruthy());
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/assist'))).toHaveLength(3);
    expect(arbitrateCalls).toBe(3);
    expect(analyzeCalls).toBe(1);
  });

  it('New chat fully resets chat, canvas, simulation and title', async () => {
    const oldText = 'Old question that must disappear';
    seedWorkspace([{ id: 'chat_old', role: 'user', text: oldText }]);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => unifiedAnalysis(),
    }) as Response));
    render(<App />);

    fireEvent.click(screen.getByTestId('run-simulation'));
    await waitFor(() => expect(screen.getByTestId('health-score').textContent).toBe('85%'));

    fireEvent.click(screen.getByTitle('New chat'));

    await waitFor(() => expect(screen.getByTestId('health-score').textContent).toBe('0%'));
    const simulationPanel = screen.getByTestId('dashboard-panel-simulation').textContent;
    expect(simulationPanel).toContain('Idle');
    expect(simulationPanel).toContain('No simulation has been run for this design.');
    expect(screen.queryByText(oldText)).toBeNull();

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(screen.getByTestId('canvas-title').textContent).toContain('Untitled System'));
    await waitFor(() => expect(document.querySelectorAll('.react-flow__node')).toHaveLength(0));
    expect(document.querySelectorAll('.react-flow__edge')).toHaveLength(0);
  });
});
