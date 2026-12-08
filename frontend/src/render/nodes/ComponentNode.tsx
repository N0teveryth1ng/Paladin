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

export const TYPE_ICON_COLORS: Partial<Record<ComponentType, { light: string; dark: string }>> = {
  service: { light: '#2563EB', dark: '#60A5FA' },
  api_gateway: { light: '#2563EB', dark: '#60A5FA' },
  load_balancer: { light: '#2563EB', dark: '#60A5FA' },
  serverless_function: { light: '#7C3AED', dark: '#A78BFA' },
  container_platform: { light: '#2563EB', dark: '#60A5FA' },
  worker: { light: '#0891B2', dark: '#22D3EE' },
  database: { light: '#16A34A', dark: '#4ADE80' },
  data_warehouse: { light: '#16A34A', dark: '#4ADE80' },
  search_index: { light: '#16A34A', dark: '#4ADE80' },
  object_storage: { light: '#059669', dark: '#34D399' },
  backup_service: { light: '#16A34A', dark: '#4ADE80' },
  cache: { light: '#DC2626', dark: '#F87171' },
  message_queue: { light: '#9333EA', dark: '#C084FC' },
  stream_platform: { light: '#EA580C', dark: '#FB923C' },
  client: { light: '#4B5563', dark: '#9CA3AF' },
  cdn: { light: '#0891B2', dark: '#22D3EE' },
  auth_provider: { light: '#D97706', dark: '#FBBF24' },
  scheduler: { light: '#0891B2', dark: '#22D3EE' },
  external_service: { light: '#475569', dark: '#94A3B8' },
  dns: { light: '#0891B2', dark: '#22D3EE' },
  waf: { light: '#DC2626', dark: '#F87171' },
  nat_gateway: { light: '#0284C7', dark: '#38BDF8' },
  vpc_endpoint: { light: '#0D9488', dark: '#2DD4BF' },
  notification_service: { light: '#EA580C', dark: '#FB923C' },
  observability: { light: '#16A34A', dark: '#4ADE80' },
  secrets_manager: { light: '#E11D48', dark: '#FB7185' },
};

export function iconColorForType(type: ComponentType, isDark: boolean): string {
  const c = TYPE_ICON_COLORS[type];
  if (c) return isDark ? c.dark : c.light;
  return isDark ? '#94A3B8' : '#475569';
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
  passed?: boolean;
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
  const passed = data.passed === true && !killed && !alerted;
  const isDark = theme === 'dark';
  const iconColor = iconColorForType(component.type, isDark);

  return (
    <div
      className={cn(
        'component-node group relative flex h-full w-full min-w-[200px] items-center rounded-lg border px-3 py-3 transition-all duration-150',
        'bg-white border-gray-200 text-gray-900 dark:bg-[#1E1E1E] dark:border-white/10 dark:text-white',
        'shadow-md',
        !killed && !alerted && !passed && 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-cyan-400/80 hover:shadow-[0_0_0_1px_rgba(34,211,238,0.45),0_14px_30px_rgba(0,0,0,0.38)]',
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
      data-passed={passed ? '1' : undefined}
      role="group"
      aria-label={`${component.name}, ${typeLabel(component.type)}, ${
        component.technology ?? 'no technology'
      }${killed ? ', killed by chaos' : ''}${data.bottleneck ? ', bottleneck' : ''}${cascading ? ', cascading failure' : ''}${passed ? ', passed simulation' : ''}`}
      style={{
        width: node.width,
        height: node.height,
        minWidth: 200,
        minHeight: node.height,
        borderLeftWidth: 1,
        borderLeftColor: undefined,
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
        } : passed ? {
          borderColor: '#22c55e',
          background: isDark ? 'rgba(20,83,45,0.35)' : 'rgba(220,252,231,0.9)',
          boxShadow: '0 0 0 1px rgba(34,197,94,0.55), 0 0 18px rgba(34,197,94,0.18)',
        } : {
          background: isDark ? '#1E1E1E' : '#FFFFFF',
          color: isDark ? '#FFFFFF' : '#111827',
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
          'bg-gray-100 border-gray-200 dark:bg-[#2A2A2A] dark:border-white/10',
        )}
        aria-hidden="true"
      >
        <Icon className="h-8 w-8" size={32} color={iconColor} />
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
