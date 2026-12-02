'use client';

import type { CSSProperties } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Layers3 } from 'lucide-react';

import { cn } from '../../../lib/utils';
import type { LayoutNode } from '../../layout/layoutTypes';

export interface GroupNodeData extends Record<string, unknown> {
  node: LayoutNode;
  theme: 'light' | 'dark';
}

export type GroupFlowNode = Node<GroupNodeData, 'group'>;

export function GroupNode({ data }: NodeProps<GroupFlowNode>) {
  const { node } = data;
  const group = node.group;
  if (group === undefined) {
    return null;
  }

  return (
    <div
      className={cn(
        'group-node relative h-full w-full rounded-lg border',
        'bg-active border border-dashed border-line-strong rounded-lg',
        group.assumed && 'assumed border-dashed',
      )}
      data-testid="group-node"
      data-group-id={group.id}
      role="group"
      aria-label={`${group.name}, group, ${group.members.length} members`}
      title="Double-click to focus this group"
      style={{
        width: node.width,
        height: node.height,
        minWidth: node.width,
        minHeight: node.height,
      } as CSSProperties}
    >
      <div className="group-header flex h-9 items-center gap-2 border-b border-line bg-hover px-3.5">
        <Layers3 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="group-name overflow-hidden text-[13px] font-medium text-fg text-ellipsis whitespace-nowrap" title={group.name}>
          {group.name}
        </span>
        <span className="group-count rounded-full bg-active px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
          {group.members.length}
        </span>
      </div>
    </div>
  );
}
