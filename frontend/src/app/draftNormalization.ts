/**
 * One shared normalizer for every draft boundary in the client.
 *
 * It repairs only deterministic shape problems: ID prefixes, obvious field
 * aliases and scalar attribute values. Anything else is left in place so the
 * backend can still report the exact node and field that is invalid. Inputs
 * are always deep-cloned; callers never see a mutated draft.
 */

import type { AssistantRequest, ChaosEvent } from '../api/types';
import type { ArchitectureDraft } from '../types/architecture.generated';

type AnyRecord = Record<string, any>;

const ID_BODY_LIMIT = 40;

const COLLECTION_PREFIXES: Record<string, string> = {
  requirements: 'req_',
  components: 'cmp_',
  connections: 'cnx_',
  groups: 'grp_',
  assumptions: 'asm_',
  flags: 'flg_',
};

const PREFIX_TO_COLLECTION: Record<string, string> = {
  req_: 'requirements',
  requirement_: 'requirements',
  r_: 'requirements',
  cmp_: 'components',
  comp_: 'components',
  component_: 'components',
  c_: 'components',
  node_: 'components',
  cnx_: 'connections',
  conn_: 'connections',
  connection_: 'connections',
  edge_: 'connections',
  x_: 'connections',
  e_: 'connections',
  grp_: 'groups',
  group_: 'groups',
  g_: 'groups',
  asm_: 'assumptions',
  assumption_: 'assumptions',
  a_: 'assumptions',
  flg_: 'flags',
  flag_: 'flags',
  f_: 'flags',
};

const KNOWN_PREFIXES = Object.keys(PREFIX_TO_COLLECTION).sort((a, b) => b.length - a.length);
const CONNECTION_ALIASES: Array<[string, string]> = [
  ['from_id', 'from'],
  ['source', 'from'],
  ['source_id', 'from'],
  ['to_id', 'to'],
  ['target', 'to'],
  ['target_id', 'to'],
];
const REQUIREMENT_ALIASES = ['requirementRefs', 'req_refs', 'requirement_ids'];
const ELEMENT_ALIASES = ['elementRefs', 'element_ids'];
const TOP_LEVEL_ATTRIBUTE_KEYS = new Set([
  'capacity_rps',
  'replicas',
  'latency_ms',
  'hourly_cost_usd',
  'protocol',
  'consistency',
  'transaction',
  'durable',
]);

function isRecord(value: unknown): value is AnyRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function cleanToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeId(raw: unknown, collection: string): unknown {
  if (typeof raw !== 'string') return raw;
  const value = cleanToken(raw);
  const prefix = KNOWN_PREFIXES.find((candidate) => value.startsWith(candidate));
  const body = (prefix === undefined ? value : value.slice(prefix.length))
    .slice(0, ID_BODY_LIMIT)
    .replace(/_+$/, '');
  return `${COLLECTION_PREFIXES[collection]}${body || 'generated'}`;
}

function uniqueId(raw: unknown, collection: string, used: Set<string>): unknown {
  if (typeof raw !== 'string') return raw;
  const base = normalizeId(raw, collection) as string;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }

  const canonicalPrefix = COLLECTION_PREFIXES[collection];
  const body = base.slice(canonicalPrefix.length);
  let candidate = base;
  let suffixIndex = 2;
  while (used.has(candidate)) {
    const suffix = `_${suffixIndex}`;
    const shortened = body
      .slice(0, Math.max(0, ID_BODY_LIMIT - suffix.length))
      .replace(/_+$/, '');
    candidate = `${canonicalPrefix}${shortened}${suffix}`;
    suffixIndex += 1;
  }
  used.add(candidate);
  return candidate;
}

function moveAlias(item: AnyRecord, alias: string, canonical: string): void {
  if (!(alias in item)) return;
  const value = item[alias];
  delete item[alias];
  if (!(canonical in item)) item[canonical] = value;
}

function mapId(value: unknown, remap: Map<string, string>): unknown {
  return typeof value === 'string' ? (remap.get(value) ?? value) : value;
}

function mapRefs(value: unknown, remap: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => mapId(item, remap));
  return mapId(value, remap);
}

function mapField(item: AnyRecord, key: string, remap: Map<string, string>): void {
  if (key in item) item[key] = mapRefs(item[key], remap);
}

function registerRemap(old: unknown, next: unknown, remap: Map<string, string>): void {
  if (typeof old !== 'string' || typeof next !== 'string' || old === next) return;
  // A duplicate raw ID must keep the first canonical target so references stay
  // attached to the element that was declared first.
  if (remap.has(old)) return;
  remap.set(old, next);
  const cleaned = cleanToken(old);
  if (cleaned !== old && !remap.has(cleaned)) remap.set(cleaned, next);
}

function coerceAttributeValue(value: unknown): unknown {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return value;
}

function normalizeAttributes(component: AnyRecord): void {
  const raw = component.attributes;
  const hadAttributes = isRecord(raw);
  const attributes: AnyRecord = {};
  if (hadAttributes) {
    for (const [key, value] of Object.entries(raw)) {
      if (value === null || value === undefined) continue;
      attributes[cleanToken(key)] = coerceAttributeValue(value);
    }
  }

  const hasTransactions = attributes.has_transactions ?? component.has_transactions;
  const hadTransactions = 'has_transactions' in attributes || 'has_transactions' in component;
  delete attributes.has_transactions;
  delete component.has_transactions;
  if (hadTransactions && hasTransactions !== undefined && !('transaction' in attributes)) {
    attributes.transaction = coerceAttributeValue(hasTransactions);
  }

  for (const key of TOP_LEVEL_ATTRIBUTE_KEYS) {
    if (!(key in component)) continue;
    const value = component[key];
    delete component[key];
    if (value !== null && value !== undefined && !(key in attributes)) {
      attributes[key] = coerceAttributeValue(value);
    }
  }

  if (hadAttributes || hadTransactions || Object.keys(attributes).length > 0) {
    component.attributes = attributes;
  }
}

function normalizeDraftInternal(draft: ArchitectureDraft): {
  draft: ArchitectureDraft;
  remap: Map<string, string>;
} {
  const copy = clone(draft) as AnyRecord;
  const remap = new Map<string, string>();
  const usedIds = new Map<string, Set<string>>(
    Object.keys(COLLECTION_PREFIXES).map(
      (collection): [string, Set<string>] => [collection, new Set<string>()],
    ),
  );

  for (const [collection] of Object.entries(COLLECTION_PREFIXES)) {
    const used = usedIds.get(collection) ?? new Set<string>();
    const items = Array.isArray(copy[collection]) ? copy[collection] : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      moveAlias(item, 'nodeId', 'id');
      moveAlias(item, 'elementId', 'id');
      if (!('id' in item)) continue;
      const next = uniqueId(item.id, collection, used);
      registerRemap(item.id, next, remap);
      item.id = next;
    }
  }

  for (const component of Array.isArray(copy.components) ? copy.components : []) {
    if (!isRecord(component)) continue;
    for (const alias of REQUIREMENT_ALIASES) moveAlias(component, alias, 'requirement_refs');
    normalizeAttributes(component);
    mapField(component, 'id', remap);
    mapField(component, 'requirement_refs', remap);
  }

  for (const connection of Array.isArray(copy.connections) ? copy.connections : []) {
    if (!isRecord(connection)) continue;
    for (const [alias, canonical] of CONNECTION_ALIASES) moveAlias(connection, alias, canonical);
    for (const alias of REQUIREMENT_ALIASES) moveAlias(connection, alias, 'requirement_refs');
    for (const key of ['id', 'from', 'to', 'requirement_refs']) mapField(connection, key, remap);
  }

  for (const group of Array.isArray(copy.groups) ? copy.groups : []) {
    if (!isRecord(group)) continue;
    moveAlias(group, 'components', 'members');
    for (const alias of REQUIREMENT_ALIASES) moveAlias(group, alias, 'requirement_refs');
    for (const key of ['id', 'members', 'parent_id', 'requirement_refs']) {
      mapField(group, key, remap);
    }
  }

  for (const assumption of Array.isArray(copy.assumptions) ? copy.assumptions : []) {
    if (!isRecord(assumption)) continue;
    for (const alias of ELEMENT_ALIASES) moveAlias(assumption, alias, 'element_refs');
    for (const key of ['id', 'element_refs']) mapField(assumption, key, remap);
  }

  for (const flag of Array.isArray(copy.flags) ? copy.flags : []) {
    if (!isRecord(flag)) continue;
    for (const alias of REQUIREMENT_ALIASES) moveAlias(flag, alias, 'requirement_refs');
    moveAlias(flag, 'resolvedBy', 'resolved_by');
    moveAlias(flag, 'resolved_assumption', 'resolved_by');
    for (const key of ['id', 'requirement_refs', 'resolved_by']) mapField(flag, key, remap);
  }

  for (const requirement of Array.isArray(copy.requirements) ? copy.requirements : []) {
    if (isRecord(requirement)) mapField(requirement, 'id', remap);
  }

  return { draft: copy as ArchitectureDraft, remap };
}

function canvasNodeCollection(node: AnyRecord, draftIds: Map<string, Set<string>>): string | null {
  const data = isRecord(node.data) ? node.data : {};
  const nested = isRecord(data.node) ? data.node : {};
  const rawKind = nested.kind ?? node.type;
  const kind = typeof rawKind === 'string' ? cleanToken(rawKind) : '';
  if (
    kind.includes('component') ||
    kind === 'node' ||
    kind === 'cmp' ||
    isRecord(nested.component) ||
    isRecord(data.component) ||
    isRecord(node.component)
  ) {
    return 'components';
  }
  if (
    kind.includes('group') ||
    ['region', 'grp', 'boundary'].includes(kind) ||
    isRecord(nested.group) ||
    isRecord(data.group) ||
    isRecord(node.group)
  ) {
    return 'groups';
  }
  if (kind.includes('connection') || kind.includes('edge') || kind === 'cnx') {
    return 'connections';
  }
  if (typeof node.id === 'string') {
    for (const [collection, ids] of draftIds) {
      if (ids.has(node.id)) return collection;
    }
  }
  return null;
}

function normalizeCanvasGraph(
  graph: unknown,
  remap: Map<string, string>,
  draft: AnyRecord | null,
): void {
  if (!isRecord(graph)) return;

  const draftIds = new Map<string, Set<string>>();
  for (const [collection] of Object.entries(COLLECTION_PREFIXES)) {
    const items = draft !== null && Array.isArray(draft[collection]) ? draft[collection] : [];
    draftIds.set(
      collection,
      new Set(
        items
          .filter((item: unknown) => isRecord(item) && typeof item.id === 'string')
          .map((item: AnyRecord) => item.id as string),
      ),
    );
  }

  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const nodeRemap = new Map<string, string>();
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    moveAlias(node, 'nodeId', 'id');
    moveAlias(node, 'elementId', 'id');
    const collection = canvasNodeCollection(node, draftIds);
    if ('id' in node) {
      const old = node.id;
      let next = mapId(old, remap);
      if (collection !== null) next = normalizeId(next, collection);
      registerRemap(old, next, nodeRemap);
      node.id = next;
    }
  }

  // Canvas renames join the same remap so selected IDs and telemetry follow them.
  for (const [old, next] of nodeRemap) remap.set(old, next);

  for (const node of nodes) {
    if (!isRecord(node) || !isRecord(node.data)) continue;
    const nested = node.data.node;
    if (isRecord(nested)) {
      moveAlias(nested, 'nodeId', 'id');
      moveAlias(nested, 'elementId', 'id');
      for (const key of ['id', 'members']) mapField(nested, key, remap);
      for (const key of ['component', 'group']) {
        const embedded = nested[key];
        if (!isRecord(embedded)) continue;
        moveAlias(embedded, 'components', 'members');
        for (const field of ['id', 'members', 'parent_id', 'requirement_refs']) {
          mapField(embedded, field, remap);
        }
      }
    }
    if (isRecord(node.data.component)) mapField(node.data.component, 'id', remap);
  }

  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  for (const edge of edges) {
    if (!isRecord(edge)) continue;
    moveAlias(edge, 'nodeId', 'id');
    moveAlias(edge, 'elementId', 'id');
    if ('id' in edge) edge.id = normalizeId(mapId(edge.id, remap), 'connections');
    for (const key of ['source', 'target']) mapField(edge, key, remap);
    const nested = isRecord(edge.data) ? edge.data.edge : null;
    if (isRecord(nested)) {
      if ('id' in nested) nested.id = normalizeId(mapId(nested.id, remap), 'connections');
      for (const key of ['from', 'to']) mapField(nested, key, remap);
    }
  }
}

function normalizeSimulationIds(value: unknown, remap: Map<string, string>): void {
  if (!isRecord(value)) return;
  for (const item of Array.isArray(value.node_loads) ? value.node_loads : []) {
    if (isRecord(item)) mapField(item, 'component_id', remap);
  }
  for (const item of Array.isArray(value.events) ? value.events : []) {
    if (isRecord(item)) {
      mapField(item, 'component_id', remap);
      mapField(item, 'connection_id', remap);
    }
  }
  for (const item of Array.isArray(value.bottlenecks) ? value.bottlenecks : []) {
    if (isRecord(item)) mapField(item, 'component_id', remap);
  }
  const checks = isRecord(value.validation) ? value.validation.checks : [];
  for (const check of Array.isArray(checks) ? checks : []) {
    if (isRecord(check)) {
      mapField(check, 'component_ids', remap);
      mapField(check, 'connection_ids', remap);
    }
  }
  const seriesNodes = isRecord(value.time_series) ? value.time_series.nodes : [];
  for (const seriesNode of Array.isArray(seriesNodes) ? seriesNodes : []) {
    if (isRecord(seriesNode)) mapField(seriesNode, 'component_id', remap);
  }
  mapField(value, 'chaos_killed_node_ids', remap);
}

export function normalizeDraftForAnalysis(draft: ArchitectureDraft): ArchitectureDraft {
  return normalizeDraftInternal(draft).draft;
}

export function normalizeDraftAndChaos(
  draft: ArchitectureDraft,
  chaosEvents: readonly ChaosEvent[],
): { draft: ArchitectureDraft; chaosEvents: ChaosEvent[] } {
  const normalized = normalizeDraftInternal(draft);
  const events = (chaosEvents ?? []).map((event) => {
    const copy = clone(event) as AnyRecord;
    mapField(copy, 'node_id', normalized.remap);
    return copy as ChaosEvent;
  });
  return { draft: normalized.draft, chaosEvents: events };
}

export function normalizeAssistantRequest(request: AssistantRequest): AssistantRequest {
  const copy = clone(request) as AnyRecord;
  let remap = new Map<string, string>();
  let draft: AnyRecord | null = null;
  if (isRecord(copy.current_architecture)) {
    const normalized = normalizeDraftInternal(copy.current_architecture as ArchitectureDraft);
    copy.current_architecture = normalized.draft;
    draft = normalized.draft as AnyRecord;
    remap = normalized.remap;
  }

  normalizeCanvasGraph(copy.canvas_graph, remap, draft);
  if (isRecord(copy.simulation)) normalizeSimulationIds(copy.simulation, remap);
  mapField(copy, 'selected_id', remap);
  return copy as AssistantRequest;
}

export function validateDraftForAnalysis(draft: ArchitectureDraft): string | null {
  const componentIds = new Set<string>();
  const reqIds = new Set((draft.requirements ?? []).map((r) => r.id));
  for (const c of draft.components ?? []) {
    if (!c.id || !/^cmp_[a-z0-9_]{1,40}$/.test(c.id)) return `Invalid component id "${c.id ?? ''}" (${c.name ?? 'unnamed'}). Expected cmp_<lowercase_id>.`;
    if (componentIds.has(c.id)) return `Duplicate component id "${c.id}" (${c.name ?? 'unnamed'}).`;
    componentIds.add(c.id);
    if (!c.name || !String(c.name).trim()) return `Component "${c.id}" is missing a name.`;
    if (!c.type || !String(c.type).trim()) return `Component "${c.name || c.id}" is missing a type.`;
    if (!c.description || !String(c.description).trim()) return `Component "${c.name || c.id}" is missing a description.`;
    if (typeof c.assumed !== 'boolean') return `Component "${c.name || c.id}" is missing the required "assumed" boolean.`;
    if (!Array.isArray(c.requirement_refs) || c.requirement_refs.length === 0) return `Component "${c.name || c.id}" is missing requirement_refs.`;
    if (c.assumed === true && (!c.rationale || !String(c.rationale).trim())) return `Component "${c.name || c.id}" is assumed but missing a rationale.`;
    if (c.requirement_refs.some((r) => !reqIds.has(r))) return `Component "${c.name || c.id}" references an unknown requirement.`;
  }
  const connIds = new Set<string>();
  for (const x of draft.connections ?? []) {
    if (!x.id || !/^cnx_[a-z0-9_]{1,40}$/.test(x.id)) return `Invalid connection id "${x.id ?? ''}". Expected cnx_<lowercase_id>.`;
    if (connIds.has(x.id) || componentIds.has(x.id)) return `Duplicate connection id "${x.id}".`;
    connIds.add(x.id);
    if (!componentIds.has(x.from)) return `Connection "${x.label || x.id}" has invalid source "${x.from}".`;
    if (!componentIds.has(x.to)) return `Connection "${x.label || x.id}" has invalid target "${x.to}".`;
    if (!x.type || !['sync', 'async'].includes(String(x.type))) return `Connection "${x.label || x.id}" has invalid type "${String(x.type)}".`;
    if (!x.label || !String(x.label).trim()) return `Connection "${x.id}" is missing a label.`;
    if (typeof x.assumed !== 'boolean') return `Connection "${x.label || x.id}" is missing the required "assumed" boolean.`;
    if (!Array.isArray(x.requirement_refs) || x.requirement_refs.length === 0) return `Connection "${x.label || x.id}" is missing requirement_refs.`;
  }
  if (!Array.isArray(draft.requirements) || draft.requirements.length === 0) return 'Architecture is missing requirements (schema requires at least 1 requirement).';
  if (!Array.isArray(draft.components) || draft.components.length === 0) return 'Architecture has no components to simulate.';
  return null;
}
