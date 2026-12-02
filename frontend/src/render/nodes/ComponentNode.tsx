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

const TYPE_CATEGORY_COLORS: Record<ComponentType, string> = {
  client: '#60A5FA',
  api_gateway: '#3B82F6',
  load_balancer: '#3B82F6',
  service: '#3B82F6',
  worker: '#38BDF8',
  database: '#22C55E',
  cache: '#34D399',
  message_queue: '#A855F7',
  object_storage: '#10B981',
  cdn: '#06B6D4',
  auth_provider: '#F59E0B',
  search_index: '#14B8A6',
  scheduler: '#F97316',
  external_service: '#94A3B8',
  dns: '#22D3EE',
  waf: '#EF4444',
  nat_gateway: '#818CF8',
  vpc_endpoint: '#2DD4BF',
  serverless_function: '#8B5CF6',
  container_platform: '#6366F1',
  stream_platform: '#C084FC',
  data_warehouse: '#EAB308',
  notification_service: '#FB7185',
  observability: '#4ADE80',
  secrets_manager: '#F43F5E',
  backup_service: '#84CC16',
};

function categoryColorFor(type: ComponentType): string {
  return TYPE_CATEGORY_COLORS[type] ?? '#64748B';
}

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
  const categoryColor = categoryColorFor(component.type);
  const isDark = theme === 'dark';

  return (
    <div
      className={cn(
        'component-node group relative flex h-full w-full items-stretch overflow-hidden rounded-xl border text-fg transition-all duration-150',
        'min-w-[150px] px-4 py-3 shadow-[0_8px_24px_rgba(0,0,0,0.25)]',
        isDark ? 'bg-[#1E293B] border-white/10 text-white' : 'bg-[#F8FAFC] border-slate-200 text-slate-900',
        !killed && !alerted && 'hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(0,0,0,0.35)] hover:border-white/20',
        component.assumed && 'assumed border-dashed',
        data.connectedToSelection && 'connected-to-selection ring-2 ring-accent/70',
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
        borderLeftWidth: 4,
        borderLeftColor: killed ? '#52525b' : alerted ? '#ef4444' : categoryColor,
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
        className="paladin-handle !h-3 !w-3 !rounded-full !border-2"
        style={{
          background: categoryColor,
          borderColor: isDark ? '#0F172A' : '#FFFFFF',
          boxShadow: `0 0 0 2px ${categoryColor}33`,
          left: -7,
        }}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="s"
        className="paladin-handle !h-3 !w-3 !rounded-full !border-2"
        style={{
          background: categoryColor,
          borderColor: isDark ? '#0F172A' : '#FFFFFF',
          boxShadow: `0 0 0 2px ${categoryColor}33`,
          right: -7,
        }}
      />

      <span
        className={cn(
          'component-icon grid h-9 w-9 shrink-0 place-items-center rounded-lg border',
          isDark ? 'border-white/10 bg-slate-900/70' : 'border-slate-200 bg-white',
        )}
        style={{ color: categoryColor }}
        aria-hidden="true"
      >
        <Icon className="h-4 w-4" strokeWidth={2} />
      </span>
      <div className="component-body flex min-w-0 flex-1 flex-col justify-center gap-1.5 pl-3">
        <div
          className={cn(
            'component-name overflow-hidden text-[13px] font-semibold leading-tight tracking-tight',
            isDark ? 'text-white' : 'text-slate-900',
          )}
          title={component.name}
        >
          {component.name}
        </div>
        <div className="component-meta flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'component-type shrink-0 text-[11px] font-medium uppercase tracking-[0.06em]',
              isDark ? 'text-zinc-400' : 'text-slate-500',
            )}
          >
            {typeLabel(component.type)}
          </span>
          {component.technology !== null && component.technology !== undefined ? (
            <span
              className={cn(
                'component-tech overflow-hidden text-ellipsis whitespace-nowrap text-[11px]',
                isDark ? 'text-zinc-500' : 'text-slate-400',
              )}
              title={component.technology}
            >
              <span className="pr-1.5 opacity-60">•</span>
              {component.technology}
            </span>
          ) : null}
        </div>
      </div>

      {component.assumed ? (
        <span className={cn(
          'assumed-pill absolute right-2 top-2 rounded-full border border-dashed px-1.5 py-0.5 text-[8px]',
          isDark ? 'border-white/20 bg-slate-900/70 text-zinc-300' : 'border-slate-300 bg-white text-slate-500',
        )}>
          assumed
        </span>
      ) : null}
      {severity !== null ? (
        <span
          className={cn(
            'severity-dot severity-' + severity,
            'absolute bottom-2 right-2 h-2.5 w-2.5 rounded-full ring-2',
            isDark ? 'ring-slate-900' : 'ring-white',
            severity === 'invalid' ? 'bg-danger' : 'bg-warn',
          )}
          title={`${severity} issue on this component`}
          aria-label={`${severity} issue`}
        />
      ) : null}
    </div>
  );
}
