import { describe, expect, it } from 'vitest';
import { iconColorForType } from '../render/nodes/ComponentNode';
import type { ComponentType } from '../types/architecture.generated';

function luminance(hex: string): number {
  const clean = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const adj = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [r, g, b].map(adj);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function contrastRatio(a: string, b: string): number {
  const L1 = luminance(a);
  const L2 = luminance(b);
  const [hi, lo] = L1 >= L2 ? [L1, L2] : [L2, L1];
  return (hi + 0.05) / (lo + 0.05);
}

const ALL_TYPES: ComponentType[] = [
  'client',
  'api_gateway',
  'load_balancer',
  'service',
  'worker',
  'database',
  'cache',
  'message_queue',
  'object_storage',
  'cdn',
  'auth_provider',
  'search_index',
  'scheduler',
  'external_service',
  'dns',
  'waf',
  'nat_gateway',
  'vpc_endpoint',
  'serverless_function',
  'container_platform',
  'stream_platform',
  'data_warehouse',
  'notification_service',
  'observability',
  'secrets_manager',
  'backup_service',
];

const NODE_BG = {
  light: '#FFFFFF',
  dark: '#1E1E1E',
} as const;

describe('node icon theme contrast', () => {
  it('gives every type icon at least 3:1 contrast against node background in light and dark', () => {
    expect(ALL_TYPES.length).toBeGreaterThanOrEqual(14);
    for (const type of ALL_TYPES) {
      for (const theme of ['light', 'dark'] as const) {
        const color = iconColorForType(type, theme === 'dark');
        const ratio = contrastRatio(color, NODE_BG[theme]);
        expect(ratio, `${type} ${theme} (${color} on ${NODE_BG[theme]})`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
