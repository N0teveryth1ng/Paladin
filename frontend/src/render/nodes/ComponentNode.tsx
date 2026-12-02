'use client';

import type { CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

import { cn } from '../../../lib/utils';
import type { LayoutNode } from '../../layout/layoutTypes';
import type { DisplayIssue } from '../../types/issues';
import { worstSeverity } from '../../types/issues';
import { getNodeIcon } from '../iconRegistry';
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
          isDark ? 'bg-[#2A2A2A] border-white/10' : 'bg-[#F3F4F6] border-slate-200',
        )}
        aria-hidden="true"
      >
        <Icon className="h-8 w-8" size={32} color={isDark ? '#E5E7EB' : '#374151'} />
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
