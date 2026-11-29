import { useEffect, useState } from 'react';

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { CanvasGraphSnapshot } from '../api/types';
import { FIXTURES, type FixtureEntry, type ThemeName } from '../app/modes';
import { layoutArchitecture } from '../layout/layout';
import type { LayoutResult } from '../layout/layoutTypes';
import { Canvas } from '../render/Canvas';
import { SidePanel } from '../render/SidePanel';
import { Toolbar } from '../render/Toolbar';
import type { Selection } from '../render/selection';

afterEach(cleanup);

function Harness({
  entry,
  theme = 'light',
  locked = false,
  focus = null,
  zoom = null,
  selection = null,
  positions,
  onGraphSnapshot,
}: {
  entry: FixtureEntry;
  theme?: ThemeName;
  locked?: boolean;
  focus?: string | null;
  zoom?: number | null;
  selection?: Selection;
  positions?: Record<string, { x: number; y: number }>;
  onGraphSnapshot?: (snapshot: CanvasGraphSnapshot) => void;
}) {
  const [result, setResult] = useState<LayoutResult | null>(null);
  const [fitNonce, setFitNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setResult(null);
    layoutArchitecture(entry.draft).then((layout) => {
      if (alive) {
        setResult(layout);
      }
    });
    return () => {
      alive = false;
    };
  }, [entry]);

  if (result === null) {
    return <div data-testid="loading" />;
  }

  return (
    <div style={{ position: 'relative', width: 1200, height: 800 }}>
      <Toolbar
        entry={entry}
        theme={theme}
        locked={locked}
        onFixture={() => {}}
        onTheme={() => {}}
        onFit={() => setFitNonce((value) => value + 1)}
      />
      <div style={{ position: 'relative', width: 1200, height: 700 }}>
        <Canvas
          result={result}
          issues={entry.issues.issues}
          theme={theme}
          locked={locked}
          focus={focus}
          zoom={zoom}
          fitNonce={fitNonce}
          fixtureName={entry.name}
          positions={positions}
          selection={selection}
          onGraphSnapshot={onGraphSnapshot}
          onSelect={() => {}}
          onClearSelection={() => {}}
          onReady={() => {}}
        />
      </div>
      <SidePanel
        entry={entry}
        result={result}
        selection={null}
        onSelect={() => {}}
        theme={theme}
      />
    </div>
  );
}

async function waitReady(): Promise<void> {
  await waitFor(
    () => {
      expect(document.querySelector('[data-layout-ready="true"]')).not.toBeNull();
    },
    { timeout: 20000 },
  );
}

function countFor(label: string): string {
  const overview = screen.getByTestId('overview-panel');
  for (const div of overview.querySelectorAll('div')) {
    const dt = div.querySelector('dt');
    const dd = div.querySelector('dd');
    if (dt?.textContent === label) {
      return dd?.textContent ?? '';
    }
  }
  throw new Error(`overview count not found: ${label}`);
}

describe('render', () => {
  it('renders the small fixture nodes, edges and group', async () => {
    const entry = FIXTURES.small;
    render(<Harness entry={entry} />);
    await waitReady();

    expect(document.querySelectorAll('[data-testid="component-node"]')).toHaveLength(
      entry.draft.components.length,
    );
    expect(document.querySelectorAll('[data-testid="architecture-edge"]')).toHaveLength(
      entry.draft.connections?.length ?? 0,
    );
    expect(document.querySelectorAll('[data-testid="group-node"]')).toHaveLength(
      entry.draft.groups?.length ?? 0,
    );
  });

  it('renders every full-coverage component and connection with distinct edge classes', async () => {
    const entry = FIXTURES.full;
    render(<Harness entry={entry} />);
    await waitReady();

    expect(document.querySelectorAll('[data-testid="component-node"]')).toHaveLength(
      entry.draft.components.length,
    );
    expect(document.querySelectorAll('[data-testid="architecture-edge"]')).toHaveLength(
      entry.draft.connections?.length ?? 0,
    );
    expect(document.querySelectorAll('.edge-sync').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.edge-async').length).toBeGreaterThan(0);
    expect(screen.getByText(/sync · solid, filled arrow/)).toBeTruthy();
    expect(screen.getByText(/async · dashed, open arrow/)).toBeTruthy();
  });

  it('shows component technology on nodes and keeps every edge label', async () => {
    const entry = FIXTURES.full;
    render(<Harness entry={entry} />);
    await waitReady();

    for (const component of entry.draft.components) {
      const node = document.querySelector(`[data-component-id="${component.id}"]`);
      expect(node).not.toBeNull();
      expect(node?.textContent).toContain(component.technology);
    }
    expect(document.querySelectorAll('.edge-label')).toHaveLength(
      entry.draft.connections?.length ?? 0,
    );
  });

  it('highlights both endpoints when a connection is selected', async () => {
    const entry = FIXTURES.full;
    const connection = entry.draft.connections?.[0];
    expect(connection).toBeDefined();
    if (!connection) return;

    render(<Harness entry={entry} selection={{ kind: 'edge', id: connection.id }} />);
    await waitReady();

    expect(document.querySelector(`[data-component-id="${connection.from}"]`)
      ?.classList.contains('connected-to-selection')).toBe(true);
    expect(document.querySelector(`[data-component-id="${connection.to}"]`)
      ?.classList.contains('connected-to-selection')).toBe(true);
  });

  it('marks assumed components, groups and connections', async () => {
    const entry = FIXTURES.broken;
    render(<Harness entry={entry} />);
    await waitReady();

    const assumedComponents = entry.draft.components.filter((component) => component.assumed);
    const assumedConnections = (entry.draft.connections ?? []).filter(
      (connection) => connection.assumed,
    );
    expect(assumedComponents.length).toBeGreaterThan(0);
    expect(assumedConnections.length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.component-node.assumed')).toHaveLength(
      assumedComponents.length,
    );
    expect(document.querySelectorAll('.edge-assumed')).toHaveLength(assumedConnections.length);
    expect(document.querySelectorAll('.group-node.assumed').length).toBeGreaterThan(0);
  });

  it('matches the side-panel counts to the fixture', async () => {
    const entry = FIXTURES.small;
    render(<Harness entry={entry} />);
    await waitReady();

    expect(countFor('Components')).toBe(String(entry.draft.components.length));
    expect(countFor('Connections')).toBe(String(entry.draft.connections?.length ?? 0));
    expect(countFor('Groups')).toBe(String(entry.draft.groups?.length ?? 0));
    expect(countFor('Requirements')).toBe(String(entry.draft.requirements.length));
    expect(countFor('Assumptions')).toBe(String(entry.draft.assumptions?.length ?? 0));
    expect(countFor('Flags')).toBe(String(entry.draft.flags?.length ?? 0));
    expect(screen.getByTestId('adjustments-panel').textContent).toContain('No layout adjustments');
  });

  it('renders canonical region boxes and stepped cross-region edges with auto fit', async () => {
    const draft = {
      title: 'Multi-region system',
      summary: '',
      requirements: [],
      components: [
        { id: 'cmp_client', name: 'Client', type: 'client', description: '', assumed: false },
        { id: 'cmp_api', name: 'API', type: 'service', description: '', assumed: false },
        { id: 'cmp_db', name: 'Database', type: 'database', description: '', assumed: false },
      ],
      connections: [
        { id: 'cnx_client_api', from: 'cmp_client', to: 'cmp_api', label: 'call', type: 'sync', assumed: false },
        { id: 'cnx_api_db', from: 'cmp_api', to: 'cmp_db', label: 'write', type: 'sync', assumed: false },
      ],
      groups: [
        { id: 'grp_us', name: 'US-East', description: '', assumed: false, members: ['cmp_api'] },
        { id: 'grp_eu', name: 'EU-West', description: '', assumed: false, members: ['cmp_db'] },
      ],
      assumptions: [],
      flags: [],
    } as Parameters<typeof layoutArchitecture>[0];

    const result = await layoutArchitecture(draft);
    let snapshotEdges: unknown[] = [];
    render(
      <div style={{ position: 'relative', width: 1200, height: 700 }}>
        <Canvas
          result={result}
          issues={[]}
          theme="light"
          locked={false}
          focus={null}
          zoom={null}
          fitNonce={0}
          fixtureName="multi-region"
          onSelect={() => {}}
          onClearSelection={() => {}}
          onGraphSnapshot={(snapshot) => { snapshotEdges = snapshot.edges; }}
          onReady={() => {}}
        />
      </div>,
    );
    await waitReady();

    expect(screen.getByText('US-East Region (us-east-1)')).toBeTruthy();
    expect(screen.getByText('EU-West Region (eu-west-1)')).toBeTruthy();
    expect(snapshotEdges.length).toBe(2);
    const edgeTypes = (snapshotEdges as Array<{ type?: string }>).map((edge) => edge.type);
    expect(edgeTypes).toContain('smoothstep');
    expect(edgeTypes).toContain('step');
  });

  it('dims local edges and highlights cross-region replication', async () => {
    const draft = {
      title: 'Global replication',
      summary: '',
      requirements: [],
      components: [
        { id: 'cmp_client', name: 'Client', type: 'client', description: '', assumed: false },
        { id: 'cmp_us_writes', name: 'US-East Database Writes', type: 'service', description: '', assumed: false, attributes: { region: 'us-east-1' } },
        { id: 'cmp_us_db', name: 'US-East Database', type: 'database', description: '', assumed: false, attributes: { region: 'us-east-1' } },
        { id: 'cmp_eu_db', name: 'EU-West Database', type: 'database', description: '', assumed: false, attributes: { region: 'eu-west-1' } },
      ],
      connections: [
        { id: 'cnx_local', from: 'cmp_client', to: 'cmp_us_writes', label: 'write', type: 'sync', assumed: false },
        { id: 'cnx_global', from: 'cmp_us_writes', to: 'cmp_eu_db', label: 'replicate', type: 'async', assumed: false },
      ],
      groups: [
        { id: 'grp_us', name: 'US-East Region', description: '', assumed: false, members: ['cmp_us_db'] },
        { id: 'grp_eu', name: 'EU-West Region', description: '', assumed: false, members: ['cmp_eu_db'] },
      ],
      assumptions: [],
      flags: [],
    } as Parameters<typeof layoutArchitecture>[0];

    const result = await layoutArchitecture(draft);
    render(
      <div style={{ position: 'relative', width: 1200, height: 700 }}>
        <Canvas
          result={result}
          issues={[]}
          theme="dark"
          locked={false}
          focus={null}
          zoom={null}
          fitNonce={0}
          fixtureName="global-replication"
          onSelect={() => {}}
          onClearSelection={() => {}}
          onReady={() => {}}
        />
      </div>,
    );
    await waitReady();

    const globalEdge = screen.getAllByTestId('architecture-edge')
      .find((edge) => edge.getAttribute('data-edge-id') === 'cnx_global');
    const localEdge = screen.getAllByTestId('architecture-edge')
      .find((edge) => edge.getAttribute('data-edge-id') === 'cnx_local');
    expect(globalEdge?.getAttribute('data-cross-region')).toBe('1');
    expect(globalEdge?.className).toContain('edge-cross-region');
    expect(globalEdge?.querySelector('path.react-flow__edge-path')?.getAttribute('class'))
      .toContain('stroke-[#a855f7]');
    expect(globalEdge?.querySelector('path.react-flow__edge-path')?.getAttribute('class'))
      .not.toContain('#E8AE55');
    expect(globalEdge?.querySelector('path.react-flow__edge-path')?.getAttribute('style'))
      .toMatch(/#a855f7|rgb\(168, 85, 247\)/i);
    expect(globalEdge?.querySelector('path.react-flow__edge-path')?.getAttribute('style'))
      .not.toMatch(/0\.92|#E8AE55/i);
    expect(localEdge?.querySelector('path.react-flow__edge-path')?.getAttribute('style'))
      .toContain('0.5');

    const node = document.querySelector('[data-component-id="cmp_us_db"]');
    expect(node?.getAttribute('style')).toContain('rgba(30, 41, 59');
  });

  it('nests replication nodes with layout-owned positions and styles cross-region edges as purple steps', async () => {
    const draft = {
      title: 'Layout-owned replication nesting',
      summary: '',
      requirements: [],
      components: [
        { id: 'cmp_client', name: 'Client', type: 'client', description: '', assumed: false },
        { id: 'cmp_us_writes', name: 'US-East Database Writes', type: 'service', description: '', assumed: false, attributes: { region: 'us-east-1' } },
        { id: 'cmp_us_db', name: 'US-East Database', type: 'database', description: '', assumed: false, attributes: { region: 'us-east-1' } },
        { id: 'cmp_eu_writes', name: 'EU-West Database Writes', type: 'service', description: '', assumed: false, attributes: { region: 'eu-west-1' } },
        { id: 'cmp_eu_db', name: 'EU-West Database', type: 'database', description: '', assumed: false, attributes: { region: 'eu-west-1' } },
      ],
      connections: [
        { id: 'cnx_us_local', from: 'cmp_client', to: 'cmp_us_writes', label: 'write', type: 'sync', assumed: false },
        { id: 'cnx_replication', from: 'cmp_us_writes', to: 'cmp_eu_writes', label: 'replicate', type: 'async', assumed: false },
      ],
      groups: [
        { id: 'grp_us', name: 'US-East Region', description: '', assumed: false, members: ['cmp_us_db'] },
        { id: 'grp_eu', name: 'EU-West Region', description: '', assumed: false, members: ['cmp_eu_db'] },
      ],
      assumptions: [],
      flags: [],
    } as Parameters<typeof layoutArchitecture>[0];

    interface SnapshotNode {
      id: string;
      parentId?: string;
      position: { x: number; y: number };
    }
    interface SnapshotEdge {
      id: string;
      type?: string;
      style?: Record<string, unknown>;
    }
    const snapshotRef: { current: { nodes: SnapshotNode[]; edges: SnapshotEdge[] } | null } = { current: null };

    const result = await layoutArchitecture(draft);
    render(
      <div style={{ position: 'relative', width: 1200, height: 700 }}>
        <Canvas
          result={result}
          issues={[]}
          theme="dark"
          locked={false}
          focus={null}
          zoom={null}
          fitNonce={0}
          fixtureName="layout-replication"
          onSelect={() => {}}
          onClearSelection={() => {}}
          onGraphSnapshot={(next) => {
            snapshotRef.current = next as { nodes: SnapshotNode[]; edges: SnapshotEdge[] };
          }}
          onReady={() => {}}
        />
      </div>,
    );
    await waitReady();

    expect(snapshotRef.current).not.toBeNull();
    const captured = snapshotRef.current;
    if (captured === null) return;
    for (const [writesId, groupId] of [
      ['cmp_us_writes', 'grp_us'],
      ['cmp_eu_writes', 'grp_eu'],
    ] as const) {
      const writes = captured.nodes.find((node) => node.id === writesId);
      const group = captured.nodes.find((node) => node.id === groupId);
      const layoutWrites = result.nodes.find((node) => node.id === writesId);
      expect(writes).toBeDefined();
      expect(group).toBeDefined();
      expect(layoutWrites).toBeDefined();
      if (writes === undefined || group === undefined || layoutWrites === undefined) continue;

      expect(writes.parentId).toBe(group.id);
      expect(layoutWrites.parentId).toBe(group.id);
      expect(writes.position).toEqual({ x: layoutWrites.x, y: layoutWrites.y });
      expect(captured.nodes.findIndex((node) => node.id === group.id))
        .toBeLessThan(captured.nodes.findIndex((node) => node.id === writes.id));
    }

    const replicationEdge = captured.edges.find((edge) => edge.id === 'cnx_replication');
    expect(replicationEdge?.type).toBe('step');
    expect(replicationEdge?.style).toEqual({
      stroke: '#a855f7',
      strokeWidth: 2,
      strokeDasharray: '5 5',
    });
    expect(captured.edges.find((edge) => edge.id === 'cnx_us_local')?.type).toBe('smoothstep');

    const renderedEdge = screen.getAllByTestId('architecture-edge')
      .find((edge) => edge.getAttribute('data-edge-id') === 'cnx_replication');
    const renderedPath = renderedEdge?.querySelector('path.react-flow__edge-path');
    expect(renderedPath?.getAttribute('class')).toContain('stroke-[#a855f7]');
    expect(renderedPath?.getAttribute('class')).not.toContain('#E8AE55');
    expect(renderedPath?.getAttribute('style')).toMatch(/#a855f7|rgb\(168, 85, 247\)/i);
    expect(renderedPath?.getAttribute('style')).not.toMatch(/#E8AE55|232, 174, 85/i);
  });

  it('shows the explicit no-issues state for both clean fixtures', async () => {
    render(<Harness entry={FIXTURES.small} />);
    await waitReady();
    expect(screen.getByTestId('issues-empty').textContent).toContain('No issues');
    cleanup();

    render(<Harness entry={FIXTURES.full} />);
    await waitReady();
    expect(screen.getByTestId('issues-empty').textContent).toContain('No issues');
  });
});
