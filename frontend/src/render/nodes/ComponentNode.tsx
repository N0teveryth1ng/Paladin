'use client';

import type { CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  Box,
  Clock,
  Cloud,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Layers,
  MessageSquare,
  Monitor,
  Network,
  Search,
  ShieldCheck,
  Activity,
  Archive,
  Bell,
  Container,
  KeyRound,
  Radio,
  Route,
  Shield,
  Waypoints,
  Warehouse,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '../../../lib/utils';
import type { LayoutNode } from '../../layout/layoutTypes';
import type { ComponentType } from '../../types/architecture.generated';
import type { DisplayIssue } from '../../types/issues';
import { worstSeverity } from '../../types/issues';
import { accentFor, typeLabel } from '../theme';

export interface ComponentNodeData extends Record<string, unknown> {
  node: LayoutNode;
  issues: DisplayIssue[];
  theme: 'light' | 'dark';
  connectedToSelection?: boolean;
  bottleneck?: boolean;
  failed?: boolean;
  killed?: boolean;
  cascading?: boolean;
}

export type ComponentFlowNode = Node<ComponentNodeData, 'component'>;

const TYPE_ICONS: Record<ComponentType, LucideIcon> = {
  client: Monitor,
  api_gateway: Network,
  load_balancer: Network,
  service: Box,
  worker: Cpu,
  database: Database,
  cache: Layers,
  message_queue: MessageSquare,
  object_storage: HardDrive,
  cdn: Globe,
  auth_provider: ShieldCheck,
  search_index: Search,
  scheduler: Clock,
  external_service: Cloud,
  dns: Route,
  waf: Shield,
  nat_gateway: Waypoints,
  vpc_endpoint: Network,
  serverless_function: Workflow,
  container_platform: Container,
  stream_platform: Radio,
  data_warehouse: Warehouse,
  notification_service: Bell,
  observability: Activity,
  secrets_manager: KeyRound,
  backup_service: Archive,
};

export function ComponentNode({ data }: NodeProps<ComponentFlowNode>) {
  const { node, issues, theme } = data;
  const component = node.component;
  if (component === undefined) {
    return null;
  }

  const accent = accentFor(component.type, theme);
  const severity = worstSeverity(issues);
  const Icon = TYPE_ICONS[component.type];
  const killed = data.killed === true;
  const cascading = data.cascading === true || (data.failed === true && !killed);
  const alerted = data.bottleneck === true || cascading;

  return (
    <div
      className={cn(
        'component-node group relative flex h-full w-full items-stretch overflow-hidden rounded-lg border text-white shadow-[0_12px_36px_-18px_rgba(0,0,0,0.95)] backdrop-blur-xl transition-all',
        'bg-zinc-900 border border-zinc-800 rounded-lg text-white text-sm p-4 min-w-[150px]',
        component.assumed && 'assumed border-dashed',
        data.connectedToSelection && 'connected-to-selection ring-2 ring-indigo-400/70',
        cascading && 'telemetry-failed',
      )}
      data-testid="component-node"
      data-component-id={component.id}
      data-type={component.type}
      data-severity={severity ?? ''}
      data-bottleneck={data.bottleneck ? '1' : undefined}
      data-failed={data.failed === true ? '1' : undefined}
      data-killed={killed ? '1' : undefined}
      data-cascading={cascading ? '1' : undefined}
      role="group"
      aria-label={`${component.name}, ${typeLabel(component.type)}, ${
        component.technology ?? 'no technology'
      }${killed ? ', killed by chaos' : ''}${data.bottleneck ? ', bottleneck' : ''}${cascading ? ', cascading failure' : ''}`}
      style={{
        width: node.width,
        height: node.height,
        minWidth: node.width,
        minHeight: node.height,
        '--component-accent': accent,
        ...(killed ? {
          borderColor: '#27272a',
          background: 'rgba(0,0,0,0.92)',
          boxShadow: '0 0 0 1px rgba(63,63,70,0.9), inset 0 0 0 1px rgba(0,0,0,0.8)',
          filter: 'grayscale(1) brightness(0.45)',
        } : alerted ? {
          borderColor: '#ef4444',
          background: 'rgba(127,29,29,0.55)',
          boxShadow: '0 0 0 2px rgba(239,68,68,0.75), 0 0 28px rgba(239,68,68,0.35)',
          animation: cascading ? 'paladin-chaos-wave 1.2s ease-in-out infinite' : undefined,
        } : {}),
      } as unknown as CSSProperties}
    >
      {cascading ? <style>{`@keyframes paladin-chaos-wave{0%,100%{box-shadow:0 0 0 2px rgba(239,68,68,.75),0 0 18px rgba(239,68,68,.25)}50%{box-shadow:0 0 0 3px rgba(239,68,68,.95),0 0 32px rgba(239,68,68,.55)}}`}</style> : null}
      <Handle
        type="target"
        position={Position.Left}
        id="t"
        className="paladin-handle !h-2 !w-2 !rounded-full !border !border-zinc-950 !bg-indigo-400 opacity-0 transition-opacity group-hover:opacity-100"
      />
      <Handle
        type="source"
        position={Position.Right}
        id="s"
        className="paladin-handle !h-2 !w-2 !rounded-full !border !border-zinc-950 !bg-indigo-400 opacity-0 transition-opacity group-hover:opacity-100"
      />

      <span
        className="component-icon grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.05] backdrop-blur"
        style={{ color: accent }}
        aria-hidden="true"
      >
        <Icon className="h-4 w-4" strokeWidth={1.8} />
      </span>
      <div className="component-body flex min-w-0 flex-1 flex-col justify-center gap-2 pl-3">
        <div className="component-name overflow-hidden text-sm font-semibold leading-tight tracking-tight text-white" title={component.name}>
          {component.name}
        </div>
        <div className="component-meta flex min-w-0 items-center gap-2 text-xs text-zinc-400">
          <span className="component-type shrink-0 font-medium capitalize text-zinc-400">{typeLabel(component.type)}</span>
          {component.technology !== null && component.technology !== undefined ? (
            <span className="component-tech overflow-hidden text-ellipsis whitespace-nowrap text-zinc-500" title={component.technology}>
              <span className="pr-1.5 text-zinc-600">•</span>
              {component.technology}
            </span>
          ) : null}
        </div>
      </div>

      {component.assumed ? (
        <span className="assumed-pill absolute right-2 top-2 rounded-full border border-dashed border-zinc-500/60 bg-[var(--paladin-frost-strong)] px-1.5 py-0.5 text-[8px] uppercase tracking-wide text-zinc-400">
          assumed
        </span>
      ) : null}
      {severity !== null ? (
        <span
          className={cn(
            'severity-dot severity-' + severity,
            'absolute bottom-2 right-2 h-2 w-2 rounded-full ring-2 ring-zinc-900',
            severity === 'invalid' ? 'bg-red-400' : 'bg-amber-400',
          )}
          title={`${severity} issue on this component`}
          aria-label={`${severity} issue`}
        />
      ) : null}
    </div>
  );
}
