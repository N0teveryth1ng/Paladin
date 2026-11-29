/**
 * Canonical display labels for cloud region groups.
 *
 * Generated architectures spell regions in many ways ("US-East",
 * "us-east-1", "EU-West Region", ...). The canvas shows one stable,
 * enterprise-style label per supported region and uses the same detection to
 * keep region-tagged nodes inside their region box. This is presentation
 * only: group ids, membership of the draft and the draft itself are untouched.
 */

import type { Component } from '../types/architecture.generated';

export const REGION_LABEL_US_EAST = 'US-East Region (us-east-1)';
export const REGION_LABEL_EU_WEST = 'EU-West Region (eu-west-1)';

export type RegionCode = 'us-east-1' | 'eu-west-1';

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

export function regionCodeFromText(value: string): RegionCode | null {
  const text = normalized(value);
  if (/(^|-)us-east(-1)?(-|$)/.test(text)) return 'us-east-1';
  if (/(^|-)eu-west(-1)?(-|$)/.test(text)) return 'eu-west-1';
  return null;
}

/** Region of a component, from its reserved `region` attribute or its name. */
export function regionCodeForComponent(component: Component): RegionCode | null {
  const attribute = component.attributes?.region;
  if (attribute !== undefined) {
    const code = regionCodeFromText(attribute);
    if (code !== null) return code;
  }
  return regionCodeFromText(component.name);
}

export function regionDisplayLabel(name: string): string {
  const code = regionCodeFromText(name);
  if (code === 'us-east-1') return REGION_LABEL_US_EAST;
  if (code === 'eu-west-1') return REGION_LABEL_EU_WEST;
  return name.trim();
}
