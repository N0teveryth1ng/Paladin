import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import App from '../App';
import { Sparkline } from '../render/Sparkline';
import type { ArchitectureDraft } from '../types/architecture.generated';

const DRAFT = {
  title: 'Telemetry system',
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
  ok: true,
  peak_rps: 1000,
  duration_s: 4,
  total_dropped_rps: 0,
  estimated_cost_usd: 0.02,
  node_loads: [],
  events: [],
  bottlenecks: [],
  time_series: {
    tick_seconds: 1,
    ticks: 4,
    nodes: [
      {
        component_id: 'cmp_client',
        name: 'Client',
        load_rps: [100, 120, 140, 160],
        latency_ms: [5, 6, 7, 8],
        queue_depth: [0, 1, 2, 3],
      },
      {
        component_id: 'cmp_service',
        name: 'Service',
        load_rps: [100, 120, 140, 160],
        latency_ms: [12, 16, 20, 24],
        queue_depth: [1, 4, 5, 0],
        failed: [false, true, true, false],
      },
    ],
  },
};

function seedWorkspace(): void {
  localStorage.setItem('paladin.workspace.v1', JSON.stringify({
    version: 1,
    draft: DRAFT,
    positions: {},
    chatMessages: [],
    chatSessions: [],
    activeChatId: null,
    checkpoints: [],
    theme: 'light',
    sidebarWidth: 400,
  }));
}

function mockSimulation(): void {
  vi.stubGlobal('fetch', vi.fn(async (_input: unknown, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({
      simulation: SIMULATION,
      cost: {
        currency: 'USD',
        monthly_hours: 730,
        hourly_total_usd: 0,
        monthly_total_usd: 0,
        compute_monthly_usd: 0,
        storage_monthly_usd: 0,
        data_transfer_monthly_usd: 0,
        total_monthly_bill_usd: 0,
        pricing_source: 'offline',
        pricing_updated_at: null,
        items: [],
      },
      security: { passed: true, findings: [] },
    }),
    text: async () => JSON.stringify({
      simulation: SIMULATION,
      cost: {
        currency: 'USD',
        monthly_hours: 730,
        hourly_total_usd: 0,
        monthly_total_usd: 0,
        compute_monthly_usd: 0,
        storage_monthly_usd: 0,
        data_transfer_monthly_usd: 0,
        total_monthly_bill_usd: 0,
        pricing_source: 'offline',
        pricing_updated_at: null,
        items: [],
      },
      security: { passed: true, findings: [] },
    }),
  }) as Response));
}

async function runAndOpenSimulation(): Promise<void> {
  seedWorkspace();
  mockSimulation();
  render(<App />);
  await waitFor(() => expect(document.querySelectorAll('[data-testid="component-node"]').length).toBe(2));
  fireEvent.click(screen.getByTestId('run-simulation'));
  await waitFor(() => expect(screen.getByTestId('dashboard-panel-simulation')).toBeTruthy());
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('live telemetry', () => {
  it('renders a labelled sparkline path without non-finite coordinates', () => {
    render(<Sparkline values={[0, 5, 2, 9]} label="queue_depth" />);
    const svg = screen.getByTestId('sparkline');
    expect(svg.getAttribute('data-metric')).toBe('queue_depth');
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('queue_depth over time');
    const path = svg.querySelector('path');
    expect(path?.getAttribute('d')).toBeTruthy();
    expect(path?.getAttribute('d')).not.toMatch(/NaN|Infinity/);

    cleanup();
    render(<Sparkline values={[]} label="latency_ms" height={56} />);
    const emptyPath = screen.getByTestId('sparkline').querySelector('path');
    expect(emptyPath?.getAttribute('d')).not.toMatch(/NaN|Infinity/);
  });

  it('renders per-node sparklines and switches the metric', async () => {
    await runAndOpenSimulation();

    const sparklines = screen.getAllByTestId('sparkline');
    expect(sparklines).toHaveLength(2);
    expect(sparklines.map((svg) => svg.getAttribute('data-metric'))).toEqual([
      'queue_depth', 'queue_depth',
    ]);
    expect(screen.getByTestId('telemetry-metric-queue').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('telemetry-metric-latency'));
    expect(screen.getAllByTestId('sparkline').map((svg) => svg.getAttribute('data-metric'))).toEqual([
      'latency_ms', 'latency_ms',
    ]);
    expect(screen.getByTestId('telemetry-metric-latency').getAttribute('aria-pressed')).toBe('true');
  });

  it('scrubs tick state onto the canvas and advances while playing', async () => {
    await runAndOpenSimulation();

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid="component-node"]').length).toBe(2));

    const slider = screen.getByTestId('playback-slider') as HTMLInputElement;
    expect(slider.max).toBe('3');
    fireEvent.change(slider, { target: { value: '1' } });
    await waitFor(() => {
      expect(document.querySelector('[data-component-id="cmp_service"]')?.getAttribute('data-failed')).toBe('1');
    });
    expect(document.querySelector('[data-component-id="cmp_client"]')?.getAttribute('data-failed')).toBeNull();
    expect(screen.getByTestId('playback-tick').textContent).toContain('1/3');

    const play = screen.getByTestId('playback-play');
    expect(play.getAttribute('aria-label')).toBe('Play telemetry');
    fireEvent.click(play);
    expect(screen.getByTestId('playback-play').getAttribute('aria-label')).toBe('Pause telemetry');
    await waitFor(() => {
      const tick = Number(screen.getByTestId('playback-tick').textContent?.split('/')[0]);
      expect(tick).toBeGreaterThan(1);
    }, { timeout: 3000 });
  });
});
