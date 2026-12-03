'use client';

import type { CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

import { cn } from '../../../lib/utils';
import type { LayoutNode } from '../../layout/layoutTypes';
import type { DisplayIssue } from '../../types/issues';
import { worstSeverity } from '../../types/issues';
import { getNodeIcon } from '../iconRegistry';
import { accentFor, typeLabel } from '../theme';
import type { ComponentType } from '../../types/architecture.generated';

type NodeAccent = { border: string; iconBg: string; iconBorder: string; iconColor: string; darkIconBg: string; darkIconBorder: string; darkIconColor: string };

const TYPE_ACCENTS: Partial<Record<ComponentType, NodeAccent>> = {
  service: { border: '#3B82F6', iconBg: 'bg-blue-50', iconBorder: 'border-blue-200', iconColor: '#2563EB', darkIconBg: 'dark:bg-blue-900/20', darkIconBorder: 'dark:border-blue-500/30', darkIconColor: '#93C5FD' },
  api_gateway: { border: '#3B82F6', iconBg: 'bg-blue-50', iconBorder: 'border-blue-200', iconColor: '#2563EB', darkIconBg: 'dark:bg-blue-900/20', darkIconBorder: 'dark:border-blue-500/30', darkIconColor: '#93C5FD' },
  load_balancer: { border: '#3B82F6', iconBg: 'bg-blue-50', iconBorder: 'border-blue-200', iconColor: '#2563EB', darkIconBg: 'dark:bg-blue-900/20', darkIconBorder: 'dark:border-blue-500/30', darkIconColor: '#93C5FD' },
  serverless_function: { border: '#3B82F6', iconBg: 'bg-blue-50', iconBorder: 'border-blue-200', iconColor: '#2563EB', darkIconBg: 'dark:bg-blue-900/20', darkIconBorder: 'dark:border-blue-500/30', darkIconColor: '#93C5FD' },
  container_platform: { border: '#3B82F6', iconBg: 'bg-blue-50', iconBorder: 'border-blue-200', iconColor: '#2563EB', darkIconBg: 'dark:bg-blue-900/20', darkIconBorder: 'dark:border-blue-500/30', darkIconColor: '#93C5FD' },
  database: { border: '#22C55E', iconBg: 'bg-green-50', iconBorder: 'border-green-200', iconColor: '#16A34A', darkIconBg: 'dark:bg-green-900/20', darkIconBorder: 'dark:border-green-500/30', darkIconColor: '#86EFAC' },
  data_warehouse: { border: '#22C55E', iconBg: 'bg-green-50', iconBorder: 'border-green-200', iconColor: '#16A34A', darkIconBg: 'dark:bg-green-900/20', darkIconBorder: 'dark:border-green-500/30', darkIconColor: '#86EFAC' },
  search_index: { border: '#22C55E', iconBg: 'bg-green-50', iconBorder: 'border-green-200', iconColor: '#16A34A', darkIconBg: 'dark:bg-green-900/20', darkIconBorder: 'dark:border-green-500/30', darkIconColor: '#86EFAC' },
  object_storage: { border: '#22C55E', iconBg: 'bg-green-50', iconBorder: 'border-green-200', iconColor: '#16A34A', darkIconBg: 'dark:bg-green-900/20', darkIconBorder: 'dark:border-green-500/30', darkIconColor: '#86EFAC' },
  backup_service: { border: '#22C55E', iconBg: 'bg-green-50', iconBorder: 'border-green-200', iconColor: '#16A34A', darkIconBg: 'dark:bg-green-900/20', darkIconBorder: 'dark:border-green-500/30', darkIconColor: '#86EFAC' },
  message_queue: { border: '#A855F7', iconBg: 'bg-purple-50', iconBorder: 'border-purple-200', iconColor: '#9333EA', darkIconBg: 'dark:bg-purple-900/20', darkIconBorder: 'dark:border-purple-500/30', darkIconColor: '#C4B5FD' },
  stream_platform: { border: '#F97316', iconBg: 'bg-orange-50', iconBorder: 'border-orange-200', iconColor: '#EA580C', darkIconBg: 'dark:bg-orange-900/20', darkIconBorder: 'dark:border-orange-500/30', darkIconColor: '#FDBA74' },
  client: { border: '#6B7280', iconBg: 'bg-gray-50', iconBorder: 'border-gray-200', iconColor: '#4B5563', darkIconBg: 'dark:bg-gray-800/60', darkIconBorder: 'dark:border-gray-500/30', darkIconColor: '#D1D5DB' },
};

const DEFAULT_ACCENT: NodeAccent = { border: '#64748B', iconBg: 'bg-slate-50', iconBorder: 'border-slate-200', iconColor: '#475569', darkIconBg: 'dark:bg-slate-800/60', darkIconBorder: 'dark:border-slate-500/30', darkIconColor: '#CBD5E1' };

function accentForType(type: ComponentType): NodeAccent {
  return TYPE_ACCENTS[type] ?? DEFAULT_ACCENT;
}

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

export function ComponentNode({ data }: NodeProps<ComponentFlowNode>) {
  const { node, issues, theme } = data;
  const component = node.component;
  if (component === undefined) {
    return null;
  }

  const accent = accentFor(component.type, theme);
  const severity = worstSeverity(issues);
  const Icon = getNodeIcon(component.type, component.technology);
  const killed = data.killed === true;
  const cascading = data.cascading === true || (data.failed === true && !killed);
  const alerted = data.bottleneck === true || cascading;
  const isDark = theme === 'dark';
  const nodeAccent = accentForType(component.type);

  return (
    <div
      className={cn(
        'component-node group relative flex h-full w-full min-w-[200px] items-center rounded-lg border px-3 py-3 transition-all duration-150',
        'bg-white border-gray-200 text-gray-900 dark:bg-[#1E1E1E] dark:border-white/10 dark:text-white',
        'shadow-md',
        !killed && !alerted && 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-cyan-400/80 hover:shadow-[0_0_0_1px_rgba(34,211,238,0.45),0_14px_30px_rgba(0,0,0,0.38)]',
        component.assumed && 'assumed border-dashed',
        data.connectedToSelection && 'connected-to-selection ring-2 ring-cyan-400/60',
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
        minWidth: 200,
        minHeight: node.height,
        borderLeftWidth: 3,
        '--component-accent': accent,
        ...(killed ? {
          borderColor: '#27272a',
          borderLeftColor: '#52525B',
          background: 'rgba(0,0,0,0.92)',
          boxShadow: '0 0 0 1px rgba(63,63,70,0.9), inset 0 0 0 1px rgba(0,0,0,0.8)',
          filter: 'grayscale(1) brightness(0.45)',
        } : alerted ? {
          borderColor: '#ef4444',
          borderLeftColor: '#ef4444',
          background: 'rgba(127,29,29,0.55)',
          boxShadow: '0 0 0 2px rgba(239,68,68,0.75), 0 0 28px rgba(239,68,68,0.35)',
          animation: cascading ? 'paladin-chaos-wave 1.2s ease-in-out infinite' : undefined,
        } : {
          borderLeftColor: nodeAccent.border,
        }),
      } as unknown as CSSProperties}
    >
      {cascading ? <style>{`@keyframes paladin-chaos-wave{0%,100%{box-shadow:0 0 0 2px rgba(239,68,68,.75),0 0 18px rgba(239,68,68,.25)}50%{box-shadow:0 0 0 3px rgba(239,68,68,.95),0 0 32px rgba(239,68,68,.55)}}`}</style> : null}
      <Handle
        type="target"
        position={Position.Left}
        id="t"
        className="paladin-handle !h-3 !w-3 !rounded-full !border-2 !border-white"
        style={{
          background: '#9CA3AF',
          borderColor: '#FFFFFF',
          left: -7,
        }}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="s"
        className="paladin-handle !h-3 !w-3 !rounded-full !border-2 !border-white"
        style={{
          background: '#9CA3AF',
          borderColor: '#FFFFFF',
          right: -7,
        }}
      />

      <div
        className={cn(
          'component-icon grid h-12 w-12 shrink-0 place-items-center rounded-lg border',
          nodeAccent.iconBg,
          nodeAccent.iconBorder,
          nodeAccent.darkIconBg,
          nodeAccent.darkIconBorder,
        )}
        aria-hidden="true"
      >
        <Icon className="h-8 w-8" size={32} color={isDark ? nodeAccent.darkIconColor : nodeAccent.iconColor} />
      </div>

      <div className="component-body min-w-0 flex-1 pl-3">
        <div
          className="component-name truncate text-sm font-bold leading-tight text-gray-900 dark:text-white"
          title={component.name}
        >
          {component.name}
        </div>
        <div
          className="component-type mt-1 truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-gray-500 dark:text-gray-400"
        >
          {typeLabel(component.type)}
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
