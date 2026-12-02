'use client';

import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';

import { cn } from '../../../lib/utils';
import type { LayoutBox, LayoutEdge, LayoutPoint } from '../../layout/layoutTypes';
import type { DisplayIssue } from '../../types/issues';
import { worstSeverity } from '../../types/issues';

/** Violet reserved for cross-region replication traffic. */
export const CROSS_REGION_COLOR = '#a855f7';

export interface ArchitectureEdgeData extends Record<string, unknown> {
  edge: LayoutEdge;
  issues: DisplayIssue[];
  parallelIndex: number;
  sourceBounds: LayoutBox | null;
  targetBounds: LayoutBox | null;
  playback?: boolean;
}

// Registered under React Flow's `smoothstep` and `step` edge types so every
// connection is routed with 90-degree steps. The custom renderer keeps issue
// labels, severity dots and the architecture-edge test hook.
export type ArchitectureFlowEdge = Edge<ArchitectureEdgeData, 'smoothstep' | 'step'>;

const HANDLE_ALIGNMENT_TOLERANCE = 6;

function isOnNodeBoundary(point: LayoutPoint, bounds: LayoutBox): boolean {
  const tolerance = HANDLE_ALIGNMENT_TOLERANCE;
  const insideX = point.x >= bounds.x - tolerance
    && point.x <= bounds.x + bounds.width + tolerance;
  const insideY = point.y >= bounds.y - tolerance
    && point.y <= bounds.y + bounds.height + tolerance;
  const onVerticalSide = Math.abs(point.x - bounds.x) <= tolerance
    || Math.abs(point.x - (bounds.x + bounds.width)) <= tolerance;
  const onHorizontalSide = Math.abs(point.y - bounds.y) <= tolerance
    || Math.abs(point.y - (bounds.y + bounds.height)) <= tolerance;
  return insideX && insideY && (onVerticalSide || onHorizontalSide);
}

export function ArchitectureEdge(props: EdgeProps<ArchitectureFlowEdge>) {
  const {
    data,
    selected,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    markerEnd,
    style,
  } = props;

  if (data === undefined) return null;

  const edge = data.edge;
  const crossRegion = edge.crossRegion;
  const severity = worstSeverity(data.issues);
  const section = edge.section;
  const sourceBounds = data.sourceBounds;
  const targetBounds = data.targetBounds;
  const routeMatchesNodes = section !== null && section.length >= 2
    && sourceBounds !== null && targetBounds !== null
    && isOnNodeBoundary(section[0], sourceBounds)
    && isOnNodeBoundary(section[section.length - 1], targetBounds)
    && Math.abs(sourceX - (sourceBounds.x + sourceBounds.width)) <= HANDLE_ALIGNMENT_TOLERANCE
    && Math.abs(targetX - targetBounds.x) <= HANDLE_ALIGNMENT_TOLERANCE
    && sourceY >= sourceBounds.y - HANDLE_ALIGNMENT_TOLERANCE
    && sourceY <= sourceBounds.y + sourceBounds.height + HANDLE_ALIGNMENT_TOLERANCE
    && targetY >= targetBounds.y - HANDLE_ALIGNMENT_TOLERANCE
    && targetY <= targetBounds.y + targetBounds.height + HANDLE_ALIGNMENT_TOLERANCE;
  // Cross-region traffic uses the built-in stepped geometry (square corners)
  // instead of ELK's curved section, while local edges keep their ELK route.
  const [fallbackPath, fallbackLabelX, fallbackLabelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: crossRegion ? 0 : 12,
  });
  const path = routeMatchesNodes && !crossRegion
    ? pointsToPath(section as LayoutPoint[])
    : fallbackPath;
  const labelX = routeMatchesNodes
    ? edge.labelBox.x + edge.labelBox.width / 2
    : fallbackLabelX;
  const labelY = routeMatchesNodes
    ? edge.labelBox.y + edge.labelBox.height / 2
    : fallbackLabelY;

  return (
    <g
      className={cn(
        'architecture-edge',
        `edge-${edge.type}`,
        crossRegion && 'edge-cross-region',
        selected && 'selected',
      )}
      data-testid="architecture-edge"
      data-edge-id={edge.id}
      data-edge-type={edge.type}
      data-cross-region={crossRegion ? '1' : undefined}
      data-severity={severity ?? ''}
    >
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        interactionWidth={24}
        style={crossRegion
          ? { ...style, ...(selected ? { strokeOpacity: 1 } : {}) }
          : { ...style, strokeOpacity: selected ? 1 : 0.5 }}
        className={cn(
          crossRegion ? 'edge-path' : 'edge-path stroke-fg-muted [stroke-width:2.5px]',
          crossRegion && 'stroke-[#a855f7] [stroke-width:2.8px]',
          edge.type === 'async' && 'edge-async [stroke-dasharray:7_5]',
          edge.type === 'sync' && 'edge-sync',
          selected && !crossRegion && 'stroke-accent [stroke-width:3.5px]',
        )}
      />
      {data.playback === true ? (
        <circle data-testid="telemetry-packet" r={3.5} fill="#38bdf8" className="telemetry-packet">
          <animateMotion dur="1.1s" repeatCount="indefinite" path={path} />
        </circle>
      ) : null}
      <EdgeLabelRenderer>
        <div
          className={cn(
            'edge-label absolute pointer-events-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium',
            crossRegion ? 'bg-[#1a1025]/95 text-fuchsia-200' : 'bg-[#0B1220]/95 text-zinc-200',
            selected && 'ring-1 ring-cyan-400/60',
          )}
          data-edge-id={edge.id}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            border: `1px solid ${crossRegion ? 'rgba(168,85,247,0.55)' : 'rgba(255,255,255,0.12)'}`,
            boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
            whiteSpace: 'nowrap',
          }}
          title={`${edge.label}${edge.technology !== null ? ` · ${edge.technology}` : ''} · Double-click to focus`}
        >
          {edge.assumed ? <span className="edge-assumed rounded bg-amber-500/20 px-1 py-px text-[8px] font-semibold uppercase tracking-[0.04em] text-amber-300">Assumed</span> : null}
          <span className="edge-label-text min-w-0">{edge.displayLabel}</span>
          {severity !== null ? (
            <span
              className={cn(
                'severity-dot severity-' + severity,
                'h-1.5 w-1.5 shrink-0 rounded-full',
                severity === 'invalid' ? 'bg-danger' : 'bg-warn',
              )}
              aria-label={`${severity} issue`}
            />
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </g>
  );
}

function pointsToPath(points: LayoutPoint[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
}
