'use client';

import { useId } from 'react';

export type SparklineTone = 'indigo' | 'amber' | 'red' | 'emerald';

const TONE_COLORS: Record<SparklineTone, string> = {
  indigo: '#818cf8',
  amber: '#fbbf24',
  red: '#f87171',
  emerald: '#34d399',
};

export interface SparklineProps {
  values: number[];
  label: string;
  tone?: SparklineTone;
  height?: number;
  testId?: string;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Dependency-free SVG trend line with a softly filled area underneath. */
export function Sparkline({ values, label, tone = 'indigo', height = 56, testId }: SparklineProps) {
  const gradientSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradientId = `sparkline-fill-${gradientSuffix}`;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 56;
  const padding = 2;
  const span = Math.max(1, safeHeight - padding * 2);
  const samples = values.filter((value) => Number.isFinite(value));
  const min = samples.length > 0 ? Math.min(...samples) : 0;
  const max = samples.length > 0 ? Math.max(...samples) : 0;
  const flat = max === min;
  const points = samples.map((value, index) => ({
    x: samples.length <= 1 ? 120 : round((index / (samples.length - 1)) * 240),
    y: round(padding + (1 - (flat ? 0.5 : (value - min) / (max - min))) * span),
  }));
  const midpoint = round(padding + span / 2);
  const linePath = points.length === 0
    ? `M 0 ${midpoint} L 240 ${midpoint}`
    : `M ${points.map((point) => `${point.x} ${point.y}`).join(' L ')}`;
  const areaPath = points.length === 0
    ? `${linePath} L 240 ${safeHeight} L 0 ${safeHeight} Z`
    : `M ${points[0].x} ${safeHeight} L ${points.map((point) => `${point.x} ${point.y}`).join(' L ')} L ${points[points.length - 1].x} ${safeHeight} Z`;
  const color = TONE_COLORS[tone];

  return (
    <svg
      data-testid={testId ?? 'sparkline'}
      data-metric={label}
      aria-label={`${label} over time`}
      role="img"
      viewBox={`0 0 240 ${safeHeight}`}
      preserveAspectRatio="none"
      className="block h-full w-full"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.32} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradientId})`} stroke="none" />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
