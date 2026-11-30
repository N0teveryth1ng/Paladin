import type { ArchitectureDraft, Component, Connection, Group } from '../types/architecture.generated';
import type { PatchOperation } from '../api/types';
import { fillSimulationAttributes } from './simulationDefaults';

const COMPONENT_TYPES = new Set(['client','api_gateway','load_balancer','service','worker','database','cache','message_queue','object_storage','cdn','auth_provider','search_index','scheduler','external_service','dns','waf','nat_gateway','vpc_endpoint','serverless_function','container_platform','stream_platform','data_warehouse','notification_service','observability','secrets_manager','backup_service']);
const CONNECTION_TYPES = new Set(['sync', 'async']);

function cloneDraft(draft: ArchitectureDraft): ArchitectureDraft {
  return JSON.parse(JSON.stringify(draft)) as ArchitectureDraft;
}

function ensureId(prefix: string, raw: unknown, used: Set<string>): string {
  const base = typeof raw === 'string' && raw.trim() ? raw.trim() : `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  let id = base;
  let i = 1;
  while (used.has(id)) id = `${base}_${i++}`;
  used.add(id);
  return id;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function asStringAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof k !== 'string' || !k) continue;
    if (v === null || v === undefined) continue;
    out[k] = typeof v === 'string' ? v : String(v);
  }
  return out;
}

function normalizeComponent(rawIn: Record<string, unknown>, id: string, fallbackReq: string, prev?: Component): Component {
  const reqRefs = asStringArray(rawIn.requirement_refs);
  const type = String(rawIn.type ?? prev?.type ?? 'service');
  const resolvedType = (COMPONENT_TYPES.has(type) ? type : (prev?.type ?? 'service')) as Component['type'];
  const rawAttributes = (rawIn.attributes && typeof rawIn.attributes === 'object' && !Array.isArray(rawIn.attributes))
    ? asStringAttributes(rawIn.attributes)
    : asStringAttributes(prev?.attributes ?? {});
  return {
    id,
    name: String(rawIn.name ?? prev?.name ?? 'New component').trim() || prev?.name || 'New component',
    type: resolvedType,
    technology: (typeof rawIn.technology === 'string' ? rawIn.technology : (rawIn.technology === null ? null : (prev?.technology ?? null))),
    description: String(rawIn.description ?? prev?.description ?? '').trim(),
    attributes: fillSimulationAttributes(resolvedType, rawAttributes),
    requirement_refs: reqRefs.length > 0 ? reqRefs : (prev?.requirement_refs?.length ? prev.requirement_refs : [fallbackReq]),
    assumed: typeof rawIn.assumed === 'boolean' ? rawIn.assumed : Boolean(prev?.assumed),
    rationale: typeof rawIn.rationale === 'string' ? rawIn.rationale : (rawIn.rationale === null ? null : (prev?.rationale ?? null)),
  };
}

function normalizeConnection(rawIn: Record<string, unknown>, id: string, fallbackReq: string, prev?: Connection): Connection {
  const reqRefs = asStringArray(rawIn.requirement_refs);
  const type = String(rawIn.type ?? prev?.type ?? 'sync');
  return {
    id,
    from: String(rawIn.from ?? rawIn.from_id ?? prev?.from ?? ''),
    to: String(rawIn.to ?? rawIn.to_id ?? prev?.to ?? ''),
    label: String(rawIn.label ?? prev?.label ?? 'Request').trim() || 'Request',
    type: (CONNECTION_TYPES.has(type) ? type : (prev?.type ?? 'sync')) as Connection['type'],
    technology: typeof rawIn.technology === 'string' ? rawIn.technology : (rawIn.technology === null ? null : (prev?.technology ?? null)),
    requirement_refs: reqRefs.length > 0 ? reqRefs : (prev?.requirement_refs?.length ? prev.requirement_refs : [fallbackReq]),
    assumed: typeof rawIn.assumed === 'boolean' ? rawIn.assumed : Boolean(prev?.assumed),
    rationale: typeof rawIn.rationale === 'string' ? rawIn.rationale : (rawIn.rationale === null ? null : (prev?.rationale ?? null)),
  };
}

function normalizeGroup(rawIn: Record<string, unknown>, id: string, validComponentIds: Set<string>, prev?: Group): Group {
  const membersRaw = rawIn.members ?? rawIn.components;
  const members = asStringArray(membersRaw).filter((cid) => validComponentIds.has(cid));
  const reqRefs = asStringArray(rawIn.requirement_refs);
  return {
    id,
    name: String(rawIn.name ?? prev?.name ?? 'Group').trim() || 'Group',
    description: String(rawIn.description ?? prev?.description ?? '').trim(),
    members: members.length > 0 ? members : (prev?.members ?? []),
    assumed: typeof rawIn.assumed === 'boolean' ? rawIn.assumed : Boolean(prev?.assumed),
    parent_id: typeof rawIn.parent_id === 'string' ? rawIn.parent_id : (rawIn.parent_id === null ? null : (prev?.parent_id ?? null)),
    rationale: typeof rawIn.rationale === 'string' ? rawIn.rationale : (rawIn.rationale === null ? null : (prev?.rationale ?? null)),
    requirement_refs: reqRefs.length > 0 ? reqRefs : prev?.requirement_refs,
  };
}

function isTruthyFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== 'false' && normalized !== '0' && normalized !== 'no' && normalized !== 'off';
  }
  return Boolean(value);
}

function failValidation(message: string, details: Record<string, unknown> = {}): never {
  console.log(`[Refactorer] VALIDATION FAILED: ${message} ${JSON.stringify(details)}`);
  console.error('[Refactorer] patch validation failed:', message, details);
  throw new Error(message);
}

function validateDraft(draft: ArchitectureDraft): void {
  if (!draft || typeof draft !== 'object') failValidation('Invalid draft');
  if (!Array.isArray(draft.components)) failValidation('Invalid components');
  const ids = new Set<string>();
  for (const c of draft.components) {
    if (!c || typeof c.id !== 'string' || !c.id) failValidation('Invalid component id');
    if (ids.has(c.id)) failValidation(`Duplicate component id: ${c.id}`, { field: 'component.id', value: c.id });
    ids.add(c.id);
    if (typeof c.name !== 'string' || !c.name.trim()) failValidation(`Invalid component name: ${c.id}`, { field: 'component.name', componentId: c.id });
    if (!COMPONENT_TYPES.has(c.type)) failValidation(`Invalid component type: ${c.id}`, { field: 'component.type', componentId: c.id, value: c.type });
    if (!Array.isArray(c.requirement_refs) || c.requirement_refs.length === 0) failValidation(`Missing requirement_refs: ${c.id}`, { field: 'component.requirement_refs', componentId: c.id });
  }
  const connIds = new Set<string>();
  for (const c of draft.connections ?? []) {
    if (!c || typeof c.id !== 'string' || !c.id) failValidation('Invalid connection id');
    if (connIds.has(c.id) || ids.has(c.id)) failValidation(`Duplicate id: ${c.id}`, { field: 'connection.id', value: c.id });
    connIds.add(c.id);
    if (!ids.has(c.from)) failValidation(`Invalid connection source ID: ${c.id} -> ${c.from}`, { field: 'connection.from', connectionId: c.id, value: c.from, knownIds: [...ids] });
    if (!ids.has(c.to)) failValidation(`Invalid connection target ID: ${c.id} -> ${c.to}`, { field: 'connection.to', connectionId: c.id, value: c.to, knownIds: [...ids] });
    if (!CONNECTION_TYPES.has(c.type)) failValidation(`Invalid connection type: ${c.id}`, { field: 'connection.type', connectionId: c.id, value: c.type });
    if (typeof c.label !== 'string') failValidation(`Invalid connection label: ${c.id}`, { field: 'connection.label', connectionId: c.id });
    if (!Array.isArray(c.requirement_refs) || c.requirement_refs.length === 0) failValidation(`Missing requirement_refs: ${c.id}`, { field: 'connection.requirement_refs', connectionId: c.id });
  }
  const groupIds = new Set<string>();
  for (const g of draft.groups ?? []) {
    if (!g || typeof g.id !== 'string' || !g.id) failValidation('Invalid group id');
    if (groupIds.has(g.id) || ids.has(g.id) || connIds.has(g.id)) failValidation(`Duplicate id: ${g.id}`, { field: 'group.id', value: g.id });
    groupIds.add(g.id);
    if (typeof g.name !== 'string' || !g.name.trim()) failValidation(`Invalid group name: ${g.id}`, { field: 'group.name', groupId: g.id });
    if (!Array.isArray(g.members)) failValidation(`Invalid group members: ${g.id}`, { field: 'group.members', groupId: g.id });
    for (const m of g.members) if (!ids.has(m)) failValidation(`Invalid group member: ${g.id} -> ${m}`, { field: 'group.members', groupId: g.id, value: m });
  }
}

function applyOne(next: ArchitectureDraft, op: PatchOperation, used: Set<string>): void {
  const fallbackReq = next.requirements[0]?.id ?? 'req_1';
  switch (op.op) {
    case 'set_title':
      if (typeof op.name === 'string' && op.name.trim()) next.title = op.name.trim();
      break;
    case 'set_summary':
      if (typeof op.summary === 'string') next.summary = op.summary.trim();
      break;
    case 'add_component': {
      const raw = (op.component ?? {}) as Record<string, unknown>;
      const id = ensureId('cmp', raw.id, used);
      const component = normalizeComponent(raw, id, fallbackReq);
      next.components.push(component);
      const groupId = typeof raw.group_id === 'string' ? raw.group_id : (typeof (raw as any).groupId === 'string' ? (raw as any).groupId : null);
      if (groupId) {
        const g = (next.groups ?? []).find((x) => x.id === groupId);
        if (g && !g.members.includes(component.id)) g.members.push(component.id);
      }
      break;
    }
    case 'update_component': {
      if (!op.id) break;
      const idx = next.components.findIndex((c) => c.id === op.id);
      if (idx < 0) break;
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const prev = next.components[idx];
      next.components[idx] = normalizeComponent({ ...prev as any, ...patch, id: prev.id }, prev.id, fallbackReq, prev);
      if ('group_id' in patch || 'groupId' in patch) {
        const newGroupId = typeof patch.group_id === 'string' ? patch.group_id : (typeof (patch as any).groupId === 'string' ? (patch as any).groupId : null);
        for (const g of next.groups ?? []) g.members = g.members.filter((m) => m !== prev.id);
        if (newGroupId) {
          const ng = (next.groups ?? []).find((g) => g.id === newGroupId);
          if (ng && !ng.members.includes(prev.id)) ng.members.push(prev.id);
        }
      }
      break;
    }
    case 'update_node': {
      if (!op.id) break;
      const idx = next.components.findIndex((c) => c.id === op.id);
      if (idx < 0) {
        console.error('[Refactorer] patch operation dropped: unknown component id for update_node', {
          componentId: op.id,
          knownIds: next.components.map((c) => c.id),
        });
        break;
      }
      const raw = op.data && typeof op.data === 'object' && !Array.isArray(op.data)
        ? op.data as Record<string, unknown>
        : {};
      const nested = raw.attributes;
      const source = nested && typeof nested === 'object' && !Array.isArray(nested)
        ? nested as Record<string, unknown>
        : raw;
      const prev = next.components[idx];
      const attributes: Record<string, string> = { ...(prev.attributes ?? {}) };
      let hasTransactions = false;
      for (const [key, value] of Object.entries(source)) {
        if (value === null || value === undefined) continue;
        attributes[key] = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
        if (key === 'has_transactions' && isTruthyFlag(value)) hasTransactions = true;
      }
      if (hasTransactions) attributes.transaction = 'true';
      next.components[idx] = normalizeComponent(
        { ...(prev as any), attributes, id: prev.id },
        prev.id,
        fallbackReq,
        prev,
      );
      break;
    }
    case 'remove_component': {
      if (!op.id) break;
      next.components = next.components.filter((c) => c.id !== op.id);
      next.connections = (next.connections ?? []).filter((c) => c.from !== op.id && c.to !== op.id);
      next.groups = (next.groups ?? []).map((g) => ({ ...g, members: g.members.filter((id) => id !== op.id) })).filter((g) => g.members.length > 0);
      break;
    }
    case 'add_connection': {
      const raw = (op.connection ?? {}) as Record<string, unknown>;
      const id = ensureId('cnx', raw.id, used);
      const conn = normalizeConnection(raw, id, fallbackReq);
      if (!next.components.some((c) => c.id === conn.from)) {
        console.error('[Refactorer] patch operation dropped: invalid connection source ID', {
          field: 'connection.from',
          connectionId: conn.id,
          value: conn.from,
          knownIds: next.components.map((c) => c.id),
        });
        break;
      }
      if (!next.components.some((c) => c.id === conn.to)) {
        console.error('[Refactorer] patch operation dropped: invalid connection target ID', {
          field: 'connection.to',
          connectionId: conn.id,
          value: conn.to,
          knownIds: next.components.map((c) => c.id),
        });
        break;
      }
      (next.connections ?? []).push(conn);
      break;
    }
    case 'update_connection': {
      if (!op.id) break;
      const conns: Connection[] = next.connections ?? [];
      const idx = conns.findIndex((c) => c.id === op.id);
      if (idx < 0) break;
      const prev = conns[idx];
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const updated = normalizeConnection({ ...prev as any, ...patch, id: prev.id }, prev.id, fallbackReq, prev);
      if (!next.components.some((c) => c.id === updated.from)) {
        console.error('[Refactorer] patch operation dropped: invalid updated connection source ID', {
          field: 'connection.from',
          connectionId: updated.id,
          value: updated.from,
          knownIds: next.components.map((c) => c.id),
        });
        break;
      }
      if (!next.components.some((c) => c.id === updated.to)) {
        console.error('[Refactorer] patch operation dropped: invalid updated connection target ID', {
          field: 'connection.to',
          connectionId: updated.id,
          value: updated.to,
          knownIds: next.components.map((c) => c.id),
        });
        break;
      }
      conns[idx] = updated;
      break;
    }
    case 'remove_connection':
      if (op.id) next.connections = (next.connections ?? []).filter((c) => c.id !== op.id);
      break;
    case 'add_group': {
      const raw = (op.group ?? {}) as Record<string, unknown>;
      const id = ensureId('grp', raw.id, used);
      const valid = new Set(next.components.map((c) => c.id));
      (next.groups ?? []).push(normalizeGroup(raw, id, valid));
      break;
    }
    case 'update_group': {
      if (!op.id) break;
      const groups: Group[] = next.groups ?? [];
      const idx = groups.findIndex((g) => g.id === op.id);
      if (idx < 0) break;
      const prev = groups[idx];
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const valid = new Set(next.components.map((c) => c.id));
      groups[idx] = normalizeGroup({ ...prev as any, ...patch, id: prev.id }, prev.id, valid, prev);
      break;
    }
    case 'remove_group':
      if (op.id) next.groups = (next.groups ?? []).filter((g) => g.id !== op.id);
      break;
    case 'bulk': {
      const ops = Array.isArray((op as any).operations) ? (op as any).operations as PatchOperation[] : [];
      for (const sub of ops) applyOne(next, sub, used);
      break;
    }
    default:
      break;
  }
}

function logAutoRepair(message: string, details: Record<string, unknown> = {}): void {
  console.log(`[Refactorer] AUTO-REPAIRED: ${message} ${JSON.stringify(details)}`);
}

function repairExistingDraft(
  draft: ArchitectureDraft,
  fallbackReq: string,
  used: Set<string>,
): void {
  draft.components = (draft.components ?? []).map((component) => {
    const raw = (component ?? {}) as unknown as Record<string, unknown>;
    const id = ensureId('cmp', raw.id, used);
    if (id !== raw.id) logAutoRepair(`Missing or duplicate component id: ${String(raw.id)}`, { generatedId: id });
    if (!COMPONENT_TYPES.has(String(raw.type ?? ''))) {
      logAutoRepair(`Invalid component type: ${id}`, { field: 'component.type', value: raw.type });
    }
    if (!asStringArray(raw.requirement_refs).length) {
      logAutoRepair(`Missing component requirement_refs: ${id}`, { field: 'component.requirement_refs' });
    }
    return normalizeComponent(raw, id, fallbackReq, component);
  });

  const validIds = new Set(draft.components.map((c) => c.id));
  draft.connections = (draft.connections ?? []).map((connection) => {
    const raw = (connection ?? {}) as unknown as Record<string, unknown>;
    const id = ensureId('cnx', raw.id, used);
    if (id !== raw.id) logAutoRepair(`Missing or duplicate connection id: ${String(raw.id)}`, { generatedId: id });
    const from = String(raw.from ?? raw.from_id ?? '');
    const to = String(raw.to ?? raw.to_id ?? '');
    if (!validIds.has(from) || !validIds.has(to)) {
      console.log(
        `[Refactorer] SKIPPED CONNECTION: ${id} unresolved endpoints ${from} -> ${to} ${JSON.stringify({ field: 'connection.endpoints', from, to, knownIds: [...validIds] })}`,
      );
      return null;
    }
    if (!asStringArray(raw.requirement_refs).length) {
      logAutoRepair(`Missing connection requirement_refs: ${id}`, {
        field: 'connection.requirement_refs',
        connectionId: id,
      });
    }
    return normalizeConnection({ ...raw, from, to }, id, fallbackReq, connection);
  }).filter((connection): connection is Connection => connection !== null);

  draft.groups = (draft.groups ?? []).map((group) => {
    const raw = (group ?? {}) as unknown as Record<string, unknown>;
    const id = ensureId('grp', raw.id, used);
    if (id !== raw.id) logAutoRepair(`Missing or duplicate group id: ${String(raw.id)}`, { generatedId: id });
    for (const member of asStringArray(raw.members ?? raw.components)) {
      if (!validIds.has(member)) {
        logAutoRepair(`Skipped group member: ${id} -> ${member}`, {
          field: 'group.members', groupId: id, value: member,
        });
      }
    }
    return normalizeGroup(raw, id, validIds, group);
  });
}

export function applyPatchOperations(draft: ArchitectureDraft, operations: PatchOperation[]): ArchitectureDraft {
  const next = cloneDraft(draft);
  next.requirements = next.requirements ?? [];
  next.components = next.components ?? [];
  next.connections = next.connections ?? [];
  next.groups = next.groups ?? [];
  const fallbackReq = next.requirements[0]?.id ?? 'req_1';
  const used = new Set<string>();

  repairExistingDraft(next, fallbackReq, used);

  for (const op of operations) applyOne(next, op, used);

  next.connections = next.connections?.length ? next.connections : [];
  next.groups = next.groups?.length ? next.groups : [];
  validateDraft(next);
  return next;
}
