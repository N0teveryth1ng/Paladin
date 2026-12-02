'use client';

import { Activity, Clock, DollarSign, Gauge, Trash2, X, Zap } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '../../components/ui/button';
import { Input, Textarea } from '../../components/ui/input';
import type { NodeLoad, SimulationResult } from '../api/types';
import type { Component, ComponentType, Connection, ConnectionType, Group } from '../types/architecture.generated';
import type { Entry, ThemeName } from '../app/modes';
import type { Selection } from './selection';

const COMPONENT_TYPES: ComponentType[] = [
  'client', 'api_gateway', 'load_balancer', 'service', 'worker', 'database', 'cache',
  'message_queue', 'object_storage', 'cdn', 'auth_provider', 'search_index', 'scheduler',
  'external_service', 'dns', 'waf', 'nat_gateway', 'vpc_endpoint', 'serverless_function', 'container_platform', 'stream_platform', 'data_warehouse', 'notification_service', 'observability', 'secrets_manager', 'backup_service',
];

const fieldClass =
  'flex flex-col gap-1.5 text-[11px] font-medium text-fg-muted';
const controlClass =
  'h-9 w-full rounded-lg border border-line bg-panel px-3 text-xs text-fg outline-none transition-colors placeholder:text-fg-faint focus-visible:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent/15';

function formatMetric(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function latestLatency(simulation: SimulationResult | null | undefined, componentId: string): number | null {
  const series = simulation?.time_series?.nodes.find((node) => node.component_id === componentId);
  if (!series || series.latency_ms.length === 0) return null;
  const value = series.latency_ms[series.latency_ms.length - 1];
  return Number.isFinite(value) ? value : null;
}

function nodeLoad(simulation: SimulationResult | null | undefined, componentId: string): NodeLoad | null {
  return simulation?.node_loads.find((load) => load.component_id === componentId) ?? null;
}

export function SidePanel({
  entry,
  selection = null,
  simulation = null,
  onChangeComponent = () => {},
  onChangeConnection = () => {},
  onChangeGroup = () => {},
  onClearSelection = () => {},
  onDelete = () => {},
}: {
  entry: Entry;
  selection?: Selection;
  result?: unknown;
  simulation?: SimulationResult | null;
  theme?: ThemeName;
  onSelect?: (selection: Selection) => void;
  onChangeComponent?: (id: string, patch: Partial<Component>) => void;
  onChangeConnection?: (id: string, patch: Partial<Connection>) => void;
  onChangeGroup?: (id: string, patch: Partial<Group>) => void;
  onClearSelection?: () => void;
  onDelete?: () => void;
}) {
  if (selection === null) return null;

  const component = selection.kind === 'component'
    ? entry.draft.components.find((item) => item.id === selection.id)
    : undefined;
  const connection = selection.kind === 'edge'
    ? (entry.draft.connections ?? []).find((item) => item.id === selection.id)
    : undefined;
  const group = selection.kind === 'group'
    ? (entry.draft.groups ?? []).find((item) => item.id === selection.id)
    : undefined;
  const load = component ? nodeLoad(simulation, component.id) : null;
  const latencyMs = component ? latestLatency(simulation, component.id) : null;

  return (
    <aside
      className="absolute right-0 top-0 bottom-0 z-30 w-[320px] overflow-y-auto border-l border-white/10 bg-[#0F172A] shadow-[-20px_0_60px_rgba(0,0,0,0.45)]"
      data-testid="side-panel"
      aria-label="Selection inspector"
      style={{ animation: 'paladin-slide-in 180ms ease-out' }}
    >
      <style>{`@keyframes paladin-slide-in{from{opacity:0;transform:translateX(24px)}to{opacity:1;transform:translateX(0)}}`}</style>
      <div className="inspector-heading flex items-center justify-between border-b border-white/10 px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-300">
        <span>{selection.kind === 'edge' ? 'Connection' : selection.kind === 'group' ? 'Group' : 'Node Inspector'}</span>
        <button type="button" className="icon-button grid h-6 w-6 place-items-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-white" onClick={onClearSelection} aria-label="Close inspector">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {component ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <div className="rounded-lg border border-white/10 bg-slate-900/60 p-3">
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
              <Activity className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              Live Telemetry
            </div>
            {simulation === null ? (
              <p className="m-0 text-[11px] leading-relaxed text-zinc-500" data-testid="node-telemetry-placeholder">
                No simulation has been run for this design. Run simulation to inspect node telemetry.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2" data-testid="node-telemetry">
                <TelemetryStat icon={Clock} label="Latency" value={latencyMs !== null ? `${formatMetric(latencyMs, 1)} ms` : '—'} />
                <TelemetryStat icon={Zap} label="Load" value={load ? `${formatMetric(load.load_rps, 0)} RPS` : '—'} />
                <TelemetryStat icon={Gauge} label="Utilization" value={load ? `${formatMetric(load.utilization * 100, 0)}%` : '—'} tone={load && load.utilization >= 0.9 ? 'danger' : load && load.utilization >= 0.7 ? 'warn' : 'default'} />
                <TelemetryStat icon={DollarSign} label="Cost/hr" value={load ? `$${formatMetric(load.hourly_cost_usd, 4)}` : '—'} />
              </div>
            )}
          </div>

          <label className={fieldClass}>Name<Input autoFocus value={component.name} className={controlClass} onChange={(event) => onChangeComponent(component.id, { name: event.target.value })} /></label>
          <label className={fieldClass}>Kind<select value={component.type} className={controlClass} onChange={(event) => onChangeComponent(component.id, { type: event.target.value as ComponentType })}>{COMPONENT_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}</select></label>
          <label className={fieldClass}>Technology<Input value={component.technology ?? ''} placeholder="Optional" className={controlClass} onChange={(event) => onChangeComponent(component.id, { technology: event.target.value || null })} /></label>
          <label className={fieldClass}>Description<Textarea rows={3} className={`${controlClass} h-auto resize-y py-2`} value={component.description} onChange={(event) => onChangeComponent(component.id, { description: event.target.value })} /></label>
          <DeleteButton onClick={onDelete}>Delete box</DeleteButton>
        </div>
      ) : null}

      {connection ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <div className="connection-endpoints flex items-center gap-2 text-xs text-fg-2">
            {entry.draft.components.find((item) => item.id === connection.from)?.name ?? connection.from}
            <span aria-hidden="true" className="text-accent">→</span>
            {entry.draft.components.find((item) => item.id === connection.to)?.name ?? connection.to}
          </div>
          <label className={fieldClass}>Label<Input autoFocus value={connection.label} className={controlClass} onChange={(event) => onChangeConnection(connection.id, { label: event.target.value })} /></label>
          <label className={fieldClass}>Flow<select value={connection.type} className={controlClass} onChange={(event) => onChangeConnection(connection.id, { type: event.target.value as ConnectionType })}><option value="sync">Request / response</option><option value="async">Async</option></select></label>
          <DeleteButton onClick={onDelete}>Delete connection</DeleteButton>
        </div>
      ) : null}

      {group ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <label className={fieldClass}>Name<Input autoFocus value={group.name} className={controlClass} onChange={(event) => onChangeGroup(group.id, { name: event.target.value })} /></label>
          <label className={fieldClass}>Description<Textarea rows={3} className={`${controlClass} h-auto resize-y py-2`} value={group.description} onChange={(event) => onChangeGroup(group.id, { description: event.target.value })} /></label>
          <DeleteButton onClick={onDelete}>Delete group</DeleteButton>
        </div>
      ) : null}
    </aside>
  );
}

function TelemetryStat({
  icon: Icon,
  label,
  value,
  tone = 'default',
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  tone?: 'default' | 'warn' | 'danger';
}) {
  const toneClass = tone === 'danger'
    ? 'text-red-400 border-red-500/30 bg-red-500/10'
    : tone === 'warn'
      ? 'text-amber-300 border-amber-500/30 bg-amber-500/10'
      : 'text-cyan-300 border-white/10 bg-white/5';
  return (
    <div className={`rounded-lg border px-3 py-3 ${toneClass}`}>
      <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
        <Icon className="h-3 w-3" aria-hidden="true" />
        {label}
      </div>
      <div className="text-2xl font-bold leading-none tabular-nums text-white">{value}</div>
    </div>
  );
}

function DeleteButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="destructive" size="xs" className="delete-button mt-1 self-start" onClick={onClick}>
      <Trash2 className="h-3 w-3" aria-hidden="true" />
      {children}
    </Button>
  );
}
