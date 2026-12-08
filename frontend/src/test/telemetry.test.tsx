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
  ok: false,
  peak_rps: 1000,
  duration_s: 4,
  total_dropped_rps: 100,
  estimated_cost_usd: 0.02,
  node_loads: [
    { component_id: 'cmp_client', name: 'Client', type: 'client', load_rps: 160, capacity_rps: 1000, utilization: 0.16, bottleneck: false, replicas: 1, latency_ms: 8, compute_latency_ms: 2, queue_latency_ms: 1, network_latency_ms: 5, hourly_cost_usd: 0 },
    { component_id: 'cmp_service', name: 'Service', type: 'service', load_rps: 160, capacity_rps: 100, utilization: 1.6, bottleneck: true, replicas: 1, latency_ms: 24, compute_latency_ms: 10, queue_latency_ms: 9, network_latency_ms: 5, hourly_cost_usd: 0.01 },
  ],
  events: [],
  bottlenecks: [{ component_id: 'cmp_service', component_name: 'Service', utilization: 1.6, dropped_rps: 60, recommendation: 'Scale Service.' }],
  chaos_killed_node_ids: [],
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

  it('renders final simulation state on canvas without playback controls', async () => {
    await runAndOpenSimulation();

    expect(screen.queryByTestId('playback-bar')).toBeNull();
    expect(screen.queryByTestId('playback-play')).toBeNull();
    expect(screen.queryByTestId('playback-slider')).toBeNull();

    fireEvent.click(screen.getByTestId('dashboard-tab-canvas'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid="component-node"]').length).toBe(2));

    // Final state: bottleneck/failed node is marked failed (red), healthy node is marked passed (green).
    expect(document.querySelector('[data-component-id="cmp_service"]')?.getAttribute('data-failed')).toBe('1');
    expect(document.querySelector('[data-component-id="cmp_client"]')?.getAttribute('data-passed')).toBe('1');
  });
});
