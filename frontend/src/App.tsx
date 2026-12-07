import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Activity, ChevronDown, ChevronRight, CircleDollarSign, Copy, History, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Plus, RefreshCw, ShieldCheck, Skull, Sparkles, Star, Terminal, Trash2, Workflow, X, Zap } from 'lucide-react';

import { Button } from '../components/ui/button';
import { Input, Textarea } from '../components/ui/input';
import { cn } from '../lib/utils';
import {
  ApiRequestError,
  AssistantJsonParseError,
  analyzeAll as analyzeAllApi,
  analyzeCost as analyzeCostApi,
  arbitratePatch as arbitratePatchApi,
  getSecurityAnalysis,
  startSecurityAnalysis,
  createRun,
  getRun,
  sendAssistant,
} from './api/client';
import type { AnalyzeAllResult, CanvasGraphSnapshot, ChatTurn, PatchOperation } from './api/types';
import type { ChaosEvent, CostItem, CostResult, GetRunResponse, RunErrorCode, RunResult, SecurityFinding, SecurityResult, SimulationResult, ValidationCheck } from './api/types';
import {
  ELAPSED_TICK_MS,
  LAYOUT_FAILURE_MESSAGE,
  POLL_INTERVAL_MS,
  errorMessage,
  isValidRunResult,
  normalizeErrorCode,
  prepareCommit,
  type PendingRun,
  type RunErrorView,
} from './app/live';
import { FIXTURES, FIXTURE_NAMES, parseMode, type Entry, type FixtureName, type ThemeName } from './app/modes';
import type { ArchitectureDraft, Component, Connection, Group } from './types/architecture.generated';
import { normalizeDraftForAnalysis, validateDraftForAnalysis } from './app/draftNormalization';
import { applyPatchOperations } from './app/patchDraft';
import { withSimulationDefaults } from './app/simulationDefaults';
import { layoutArchitecture, type LayoutResult } from './layout/layout';
import { displayEdgeLabel } from './layout/nodeSizes';
import { regionDisplayLabel } from './layout/regionLabels';
import { Canvas } from './render/Canvas';
import { copyPngToClipboard, downloadPng, downloadWorkspaceBundle, downloadWorkspaceFile, openWorkspaceFile, toMermaid } from './render/diagramExport';
import { ErrorBoundary } from './render/ErrorBoundary';
import { PromptBox } from './render/PromptBox';
import { RunStatus } from './render/RunStatus';
import { SidePanel } from './render/SidePanel';

import type { Selection } from './render/selection';


interface Committed {
  entry: Entry;
  layout: LayoutResult;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status?: 'working' | 'complete' | 'failed';
  activity?: 'chat' | 'design';
}

type RunIntent = 'create' | 'update';
type DashboardTab = 'canvas' | 'simulation' | 'cost' | 'security' | 'chaos';
type MetricTone = 'neutral' | 'good' | 'warn' | 'bad';

const DASHBOARD_TABS: Array<{ id: DashboardTab; label: string; icon: typeof Workflow }> = [
  { id: 'canvas', label: 'Canvas', icon: Workflow },
  { id: 'simulation', label: 'Simulation', icon: Activity },
  { id: 'cost', label: 'Cost', icon: CircleDollarSign },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'chaos', label: 'Chaos', icon: Skull },
];

const METRIC_TONES: Record<MetricTone, string> = {
  neutral: 'text-gray-900 dark:text-white',
  good: 'text-emerald-600 dark:text-emerald-400',
  warn: 'text-amber-600 dark:text-amber-400',
  bad: 'text-red-600 dark:text-red-400',
};

const SEVERITY_TONES: Record<SecurityFinding['severity'], string> = {
  critical: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  warning: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  info: 'bg-gray-100 text-gray-700 dark:bg-[#333333] dark:text-zinc-300',
};

const SEVERITY_ORDER: Record<SecurityFinding['severity'], number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

function formatMetric(value: number | undefined | null, decimals = 0): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function utilizationPercent(utilization: number): number {
  return Math.round(utilization * 100);
}

function topCostItems(items: CostItem[], limit = 5): CostItem[] {
  return [...items].sort((a, b) => b.monthly_cost_usd - a.monthly_cost_usd).slice(0, limit);
}

function utilizationTone(utilization: number): MetricTone {
  const percent = utilization * 100;
  return percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : 'good';
}

function PanelCard({ label, meta, children, bodyClassName = 'p-4', className }: {
  label: string;
  meta?: string;
  children: ReactNode;
  bodyClassName?: string;
  className?: string;
}) {
  return (
    <section className={cn('rounded-lg border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#1E1E1E]', className)}>
      <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-4 py-2.5 dark:border-white/10">
        <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.04em] text-gray-600 dark:text-zinc-300">{label}</h3>
        {meta !== undefined ? <span className="text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">{meta}</span> : null}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

function MetricTile({ label, value, tone = 'neutral' }: { label: string; value: string; tone?: MetricTone }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-3 shadow-sm dark:border-white/10 dark:bg-[#1E1E1E]">
      <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-gray-500 dark:text-zinc-400">{label}</div>
      <div className={cn('mt-1.5 text-[20px] font-semibold tabular-nums tracking-tight', METRIC_TONES[tone])}>{value}</div>
    </div>
  );
}

function UtilizationBar({ utilization }: { utilization: number }) {
  const width = Math.min(100, Math.max(0, utilization * 100));
  return (
    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-white/10">
      <div
        className={cn('h-full rounded-full', utilizationTone(utilization) === 'bad' ? 'bg-red-500' : utilizationTone(utilization) === 'warn' ? 'bg-amber-500' : 'bg-emerald-500')}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-5 py-12 text-center dark:border-white/15 dark:bg-[#252525]">
      <span className="h-1.5 w-1.5 rounded-full bg-gray-400 dark:bg-zinc-500" aria-hidden="true" />
      <p className="m-0 text-[12px] font-semibold text-gray-900 dark:text-white">{title}</p>
      <p className="m-0 max-w-sm text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">{detail}</p>
    </div>
  );
}

function SeverityChip({ severity }: { severity: SecurityFinding['severity'] }) {
  return (
    <span className={cn('inline-flex h-5 items-center rounded-md px-1.5 text-[11px] font-medium capitalize', SEVERITY_TONES[severity])}>
      {severity}
    </span>
  );
}

const VALIDATION_GROUPS: Array<{ id: string; label: string; tiers: number[] }> = [
  { id: 'topology', label: 'Topology failures', tiers: [1] },
  { id: 'security', label: 'Security risks', tiers: [2] },
  { id: 'performance', label: 'Performance bottlenecks', tiers: [3] },
  { id: 'data', label: 'Data risks', tiers: [4] },
  { id: 'network', label: 'Network risks', tiers: [5] },
];

function ValidationGroupPanel({ group, checks, hasSimulation }: {
  group: (typeof VALIDATION_GROUPS)[number];
  checks: ValidationCheck[];
  hasSimulation: boolean;
}) {
  const issues = checks.filter((check) => check.status === 'fail' && group.tiers.includes(check.tier));
  return (
    <section data-testid={`validation-group-${group.id}`} className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#1E1E1E]">
      <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-4 py-2.5 dark:border-white/10">
        <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.04em] text-gray-600 dark:text-zinc-300">{group.label}</h3>
        <span className={cn('text-[11px] tabular-nums', issues.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-zinc-400')}>
          {hasSimulation ? `${issues.length} ${issues.length === 1 ? 'Issue' : 'Issues'}` : '—'}
        </span>
      </div>
      <div className="p-3">
        {!hasSimulation ? (
          <p className="m-0 text-[11px] leading-relaxed text-gray-400 dark:text-zinc-500">Awaiting simulation.</p>
        ) : issues.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-ok/20 bg-ok/[0.05] px-3 py-2.5 text-[11px] text-ok">
            <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
            All checks passed
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {issues.map((check) => (
              <li
                key={check.id}
                data-testid={`validation-check-${check.id}`}
                className={cn(
                  'rounded-lg border px-3 py-2.5',
                  check.severity === 'critical'
                    ? 'border-danger/30 border-l-2 border-l-danger/70 bg-danger/[0.04]'
                    : 'border-warn/30 border-l-2 border-l-warn/70 bg-warn/[0.04]',
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] font-medium text-gray-500 dark:text-zinc-400">{check.id}</span>
                  <SeverityChip severity={check.severity} />
                  <span className="text-[12px] font-medium text-gray-900 dark:text-white">{check.title}</span>
                </div>
                <p className="m-0 mt-1 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">{check.message}</p>
                {check.recommendation ? (
                  <p className="m-0 mt-1 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">Fix: {check.recommendation}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface ActiveChatRun {
  assistantId: string;
  intent: RunIntent;
}

interface ChatSession {
  id: string;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
  draft?: ArchitectureDraft;
  positions?: Record<string, { x: number; y: number }>;
  pinned?: boolean;
}

interface DesignCheckpoint {
  id: string;
  name: string;
  createdAt: string;
  draft: ArchitectureDraft;
  positions: Record<string, { x: number; y: number }>;
}

interface WorkspaceSnapshot {
  version: 1;
  draft: ArchitectureDraft;
  positions: Record<string, { x: number; y: number }>;
  chatMessages: ChatMessage[];
  chatSessions: ChatSession[];
  activeChatId: string | null;
  checkpoints: DesignCheckpoint[];
  theme: ThemeName;
  sidebarWidth: number;
}

const WORKSPACE_KEY = 'paladin.workspace.v1';
const CHAT_CLEANUP_KEY = 'paladin.chats.cleaned.v1';
const MAX_CHAT_SESSIONS = 30;

function chatTitle(messages: ChatMessage[], fallback: string): string {
  return messages.find((m) => m.role === 'user')?.text.slice(0, 60) || fallback || 'New chat';
}

function analysisErrorMessage(cause: unknown): string {
  return cause instanceof ApiRequestError
    ? cause.message
    : 'Could not connect to the local analysis backend.';
}

function normalizeChatMessages(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>();
  return messages.map((message) => {
    const id = typeof message.id === 'string' && message.id && !seen.has(message.id) ? message.id : newId('chat');
    seen.add(id);
    return id === message.id ? message : { ...message, id };
  });
}

function loadWorkspaceSnapshot(): WorkspaceSnapshot | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot> & { activeChatId?: unknown };
    if (!parsed || parsed.version !== 1 || !parsed.draft) return null;
    const checkpoints = Array.isArray(parsed.checkpoints) ? parsed.checkpoints.slice(0, 30) as DesignCheckpoint[] : [];

    const cleanupDone = localStorage.getItem(CHAT_CLEANUP_KEY) === '1';
    if (!cleanupDone) {
      localStorage.setItem(CHAT_CLEANUP_KEY, '1');
      const freshId = newChatSessionId();
      const freshSession: ChatSession = { id: freshId, title: 'New chat', updatedAt: new Date().toISOString(), messages: [] };
      return {
        version: 1,
        draft: parsed.draft as ArchitectureDraft,
        positions: (parsed.positions && typeof parsed.positions === 'object') ? parsed.positions as Record<string, { x: number; y: number }> : {},
        chatMessages: [],
        chatSessions: [freshSession],
        activeChatId: freshId,
        checkpoints,
        theme: parsed.theme === 'dark' ? 'dark' : 'light',
        sidebarWidth: typeof parsed.sidebarWidth === 'number' ? parsed.sidebarWidth : 400,
      };
    }

    const chatMessages = normalizeChatMessages(Array.isArray(parsed.chatMessages) ? parsed.chatMessages.slice(-100) as ChatMessage[] : []);
    let chatSessions = (Array.isArray(parsed.chatSessions) ? parsed.chatSessions.slice(0, MAX_CHAT_SESSIONS) as ChatSession[] : [])
      .map((session) => ({ ...session, messages: normalizeChatMessages(Array.isArray(session.messages) ? session.messages : []) }));
    let activeChatId = typeof parsed.activeChatId === 'string' ? parsed.activeChatId : null;
    if (!activeChatId || !chatSessions.some((s) => s.id === activeChatId)) {
      const id = activeChatId ?? newChatSessionId();
      const session: ChatSession = { id, title: chatTitle(chatMessages, 'New chat'), updatedAt: new Date().toISOString(), messages: chatMessages };
      chatSessions = [session, ...chatSessions.filter((s) => s.id !== id)].slice(0, MAX_CHAT_SESSIONS);
      activeChatId = id;
    } else if (chatMessages.length > 0) {
      chatSessions = chatSessions.map((s) => s.id === activeChatId ? { ...s, messages: chatMessages, title: chatTitle(chatMessages, s.title), updatedAt: s.updatedAt } : s);
    }
    const active = chatSessions.find((s) => s.id === activeChatId);
    return {
      version: 1,
      draft: (active?.draft as ArchitectureDraft | undefined) ?? (parsed.draft as ArchitectureDraft),
      positions: (active?.positions && typeof active.positions === 'object') ? active.positions as Record<string, { x: number; y: number }> : ((parsed.positions && typeof parsed.positions === 'object') ? parsed.positions as Record<string, { x: number; y: number }> : {}),
      chatMessages: active?.messages ?? [],
      chatSessions,
      activeChatId,
      checkpoints,
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      sidebarWidth: typeof parsed.sidebarWidth === 'number' ? parsed.sidebarWidth : 400,
    };
  } catch {
    return null;
  }
}

function saveWorkspaceSnapshot(snapshot: WorkspaceSnapshot): void {
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore quota/storage errors
  }
}

function newChatSessionId(): string {
  return `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

interface PatchProposal {
  assistantId: string;
  reply: string;
  operations: PatchOperation[];
  summary: string[];
}

const REFACTOR_MAX_ATTEMPTS = 3;
const REFACTOR_PROMPT = 'Fix the bottlenecks.';

type PlanStep = 'idle' | 'classifying' | 'planning' | 'validating' | 'applying' | 'done';

const PLAN_LABELS: Record<PlanStep, string> = {
  idle: '',
  classifying: 'Classifying intent…',
  planning: 'Planning patch…',
  validating: 'Validating…',
  applying: 'Applying…',
  done: 'Done',
};

function summarizePatchOperations(ops: PatchOperation[], draft: ArchitectureDraft): string[] {
  const byId = new Map(draft.components.map((c) => [c.id, c.name]));
  const connById = new Map((draft.connections ?? []).map((c) => [c.id, c.label]));
  const grpById = new Map((draft.groups ?? []).map((g) => [g.id, g.name]));
  return ops.map((op) => {
    switch (op.op) {
      case 'set_title': return `Set title: ${op.name ?? ''}`;
      case 'set_summary': return 'Update summary';
      case 'add_component': return `+ Add component: ${String((op.component as any)?.name ?? 'component')}`;
      case 'update_component': return `~ Update component: ${byId.get(op.id ?? '') ?? op.id ?? 'component'}`;
      case 'update_node': return `~ Update node properties: ${byId.get(op.id ?? '') ?? op.id ?? 'node'}`;
      case 'remove_component': return `- Remove component: ${byId.get(op.id ?? '') ?? op.id ?? 'component'}`;
      case 'add_connection': {
        const c: any = op.connection ?? {};
        return `+ Add connection: ${byId.get(c.from_id ?? c.from) ?? c.from_id ?? c.from ?? '?'} → ${byId.get(c.to_id ?? c.to) ?? c.to_id ?? c.to ?? '?'} (${c.label ?? 'link'})`;
      }
      case 'update_connection': return `~ Update connection: ${connById.get(op.id ?? '') ?? op.id ?? 'connection'}`;
      case 'remove_connection': return `- Remove connection: ${connById.get(op.id ?? '') ?? op.id ?? 'connection'}`;
      case 'add_group': return `+ Add group: ${String((op.group as any)?.name ?? 'group')}`;
      case 'update_group': return `~ Update group: ${grpById.get(op.id ?? '') ?? op.id ?? 'group'}`;
      case 'remove_group': return `- Remove group: ${grpById.get(op.id ?? '') ?? op.id ?? 'group'}`;
      default: return `~ ${op.op}`;
    }
  });
}

function refactorResolved(before: SimulationResult, after: SimulationResult): boolean {
  if (after.ok) return true;
  const beforeHealth = before.validation?.health_score ?? 0;
  const afterHealth = after.validation?.health_score ?? 0;
  return (
    after.bottlenecks.length === 0
    && afterHealth > beforeHealth
    && after.total_dropped_rps <= before.total_dropped_rps
  );
}

interface DesignTemplate {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

const DESIGN_TEMPLATES: DesignTemplate[] = [
  { id: 'url-shortener', name: 'URL Shortener', description: 'TinyURL-style service with redirects, analytics, and caching.', prompt: 'Design a scalable URL shortener like TinyURL. Include API, redirect service, key generation, database, cache, analytics, and CDN/edge considerations.' },
  { id: 'event-driven', name: 'Event-Driven System', description: 'Async producers, broker, consumers, and observability.', prompt: 'Design an event-driven architecture for order processing. Include producers, message broker, consumer services, dead-letter handling, storage, and monitoring.' },
  { id: 'crud', name: 'CRUD App', description: 'Classic web app with API, DB, auth, and frontend.', prompt: 'Design a classic CRUD web application with frontend, API gateway/backend service, authentication, relational database, object storage, and background jobs.' },
  { id: 'realtime-chat', name: 'Realtime Chat', description: 'WebSocket chat with presence, storage, and delivery.', prompt: 'Design a realtime chat system with web/mobile clients, websocket gateway, chat service, presence, message store, push notifications, and media storage.' },
];

const REMIX_ACTIONS: Array<{ id: string; label: string; prompt: string }> = [
  { id: 'ha', label: 'Make it highly available', prompt: 'Make this architecture highly available. Add redundancy, failover, health checks, and remove single points of failure where appropriate.' },
  { id: 'multi-region', label: 'Add multi-region', prompt: 'Evolve this architecture for multi-region deployment with replication, global routing, and region failover considerations.' },
  { id: 'security', label: 'Harden security', prompt: 'Review and improve security: add authn/authz, secrets management, WAF/rate limiting, encryption, and audit logging where appropriate.' },
  { id: 'observability', label: 'Add observability', prompt: 'Add observability components: metrics, logs, traces, alerting, and dashboards, integrated with the existing services.' },
];

const EMPTY_LAYOUT: LayoutResult = {
  title: 'Untitled System',
  nodes: [],
  edges: [],
  adjustments: [],
  width: 0,
  height: 0,
};

function blankDocument(): Committed {
  return {
    entry: {
      name: 'live',
      label: 'Untitled System',
      file: 'canvas',
      draft: {
        title: 'Untitled System',
        summary: '',
        requirements: [{
          id: 'req_canvas',
          text: 'User-created system design.',
          kind: 'functional',
          source: 'inferred',
        }],
        components: [],
        connections: [],
        groups: [],
        assumptions: [],
        flags: [],
      },
      issues: { fixture: 'canvas', rules_version: '1.1', issues: [] },
    },
    layout: EMPTY_LAYOUT,
  };
}

function nextId(prefix: string, existing: string[]): string {
  let suffix = 1;
  while (existing.includes(`${prefix}_manual_${suffix}`)) suffix += 1;
  return `${prefix}_manual_${suffix}`;
}

function canvasRequirement(draft: ArchitectureDraft): { draft: ArchitectureDraft; id: string } {
  const existing = draft.requirements.find((item) => item.id === 'req_canvas');
  if (existing !== undefined) return { draft, id: existing.id };
  const id = nextId('req', draft.requirements.map((item) => item.id));
  return {
    id,
    draft: {
      ...draft,
      requirements: [...draft.requirements, {
        id,
        text: 'The user is composing this architecture on the canvas.',
        kind: 'functional',
        source: 'inferred',
      }],
    },
  };
}

function layoutWithPositions(
  layout: LayoutResult,
  positions: Record<string, { x: number; y: number }>,
): LayoutResult {
  return {
    ...layout,
    nodes: layout.nodes.map((node) => {
      const position = positions[node.id];
      return position === undefined ? node : { ...node, x: position.x, y: position.y };
    }),
  };
}

function canvasGraphSnapshot(
  layout: LayoutResult,
  draft: ArchitectureDraft,
  positions: Record<string, { x: number; y: number }>,
): CanvasGraphSnapshot {
  // Before ELK finishes, the canvas has no nodes yet. Fall back to the exact
  // draft that React Flow is about to render so chat never sees an empty graph.
  if (layout.nodes.length === 0 && draft.components.length > 0) {
    return {
      nodes: draft.components.map((component) => ({
        id: component.id,
        type: 'component',
        position: positions[component.id] ?? { x: 0, y: 0 },
        data: { node: { id: component.id, kind: 'component', component } },
      })),
      edges: (draft.connections ?? []).map((connection) => ({
        id: connection.id,
        source: connection.from,
        target: connection.to,
        data: {
          edge: {
            id: connection.id,
            from: connection.from,
            to: connection.to,
            label: connection.label,
            type: connection.type,
            technology: connection.technology,
          },
        },
      })),
    };
  }
  return {
    nodes: layout.nodes.map((node) => ({
      id: node.id,
      type: node.kind,
      position: positions[node.id] ?? { x: node.x, y: node.y },
      data: node.kind === 'component'
        ? { node: { ...node, component: node.component ?? null } }
        : { node: { ...node, group: node.group ?? null } },
    })),
    edges: layout.edges.map((edge) => ({
      id: edge.id,
      source: edge.from,
      target: edge.to,
      data: { edge },
    })),
  };
}

function refreshLayoutData(layout: LayoutResult, draft: ArchitectureDraft): LayoutResult {
  const components = new Map(draft.components.map((item) => [item.id, item]));
  const groups = new Map((draft.groups ?? []).map((item) => [item.id, item]));
  const connections = new Map((draft.connections ?? []).map((item) => [item.id, item]));
  return {
    ...layout,
    title: draft.title,
    nodes: layout.nodes.map((node) => {
      if (node.kind === 'component') return { ...node, component: components.get(node.id) };
      const draftGroup = groups.get(node.id);
      if (draftGroup === undefined) return node;
      return {
        ...node,
        group: {
          ...draftGroup,
          name: regionDisplayLabel(draftGroup.name),
          members: node.group?.members ?? draftGroup.members,
        },
      };
    }),
    edges: layout.edges.map((edge) => {
      const connection = connections.get(edge.id);
      return connection === undefined ? edge : {
        ...edge,
        label: connection.label,
        displayLabel: displayEdgeLabel(connection.label),
        type: connection.type,
        technology: connection.technology ?? null,
        assumed: connection.assumed,
      };
    }),
  };
}



function buildUpdatePrompt(draft: ArchitectureDraft, request: string): string {
  return [
    'Apply the user request as a targeted update to the existing architecture below.',
    'Do not redesign the system from scratch. Preserve existing component, connection, group, and requirement IDs and all unrelated design decisions.',
    'Only change what the user asks for. If adding or removing an element, keep every reference valid and preserve the required schema fields.',
    'Return the complete updated architecture object matching the supplied JSON Schema.',
    '',
    'Existing architecture JSON:',
    JSON.stringify(draft),
    '',
    'User request:',
    request,
  ].join('\n');
}

function friendlyErrorMessage(text: string): string {
  if (text.includes('exceeds 16 KB')) return 'That change was too large to send. Try a smaller request.';
  if (text.includes('Patch rejected')) return "That edit didn't pass validation. Try rephrasing.";
  return 'Something went wrong.';
}

function ChatErrorCard({
  raw,
  onRetry,
}: {
  raw: string;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 rounded-md border border-danger/20 border-l-[3px] border-l-danger bg-danger/[0.06]">
      <div className="px-3 py-2">
        <p className="m-0 text-[12px] leading-5 text-danger">{friendlyErrorMessage(raw)}</p>
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-gray-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/5"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label="Toggle error details"
          >
            {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
            Details
          </button>
          <button
            type="button"
            className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-gray-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/5"
            onClick={() => { void navigator.clipboard.writeText(raw); setCopied(true); window.setTimeout(() => setCopied(false), 1200); }}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-gray-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/5"
            onClick={onRetry}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
        {open ? (
          <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-white/80 p-2 font-mono text-[11px] leading-4 text-gray-700 dark:bg-black/20 dark:text-zinc-300">{raw}</pre>
        ) : null}
      </div>
    </div>
  );
}

export default function App() {
  const initial = useMemo(() => parseMode(window.location.search, true), []);
  const [restored] = useState(loadWorkspaceSnapshot);
  const [theme, setTheme] = useState<ThemeName>(restored?.theme ?? initial.theme);
  const [selection, setSelection] = useState<Selection>(null);
  const [committed, setCommitted] = useState<Committed>(() => {
    if (!restored?.draft) return blankDocument();
    const base = blankDocument();
    return {
      ...base,
      entry: {
        ...base.entry,
        label: restored.draft.title || base.entry.label,
        draft: restored.draft,
      },
    };
  });
  const [pending, setPending] = useState<PendingRun | null>(null);
  const [runError, setRunError] = useState<RunErrorView | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [overviewNonce, setOverviewNonce] = useState(0);
  const [canvasClearNonce, setCanvasClearNonce] = useState(0);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>(restored?.positions ?? {});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.innerWidth <= 760);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const w = restored?.sidebarWidth;
    if (typeof w === 'number') return Math.min(560, Math.max(320, Math.round(w)));
    return 400;
  });
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(restored?.chatMessages ?? []);
  const [chatInput, setChatInput] = useState('');
  const [chatSessions, setChatSessions] = useState<ChatSession[]>(restored?.chatSessions ?? []);
  const [activeChatId, setActiveChatId] = useState<string>(() => restored?.activeChatId ?? (restored?.chatSessions?.[0]?.id ?? newChatSessionId()));
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);
  const [refactorBusy, setRefactorBusy] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);
  void historyTick;
  const [checkpoints, setCheckpoints] = useState<DesignCheckpoint[]>(restored?.checkpoints ?? []);
  const [pendingProposal, setPendingProposal] = useState<PatchProposal | null>(null);
  const [planStep, setPlanStep] = useState<PlanStep>('idle');
  const [chatSearch, setChatSearch] = useState('');
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importKind, setImportKind] = useState<'readme' | 'openapi' | 'terraform' | 'docker-compose' | 'repo-tree' | 'other'>('readme');
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>('canvas');
  const [simulation, setSimulation] = useState<SimulationResult | null>(null);
  const [costAnalysis, setCostAnalysis] = useState<CostResult | null>(null);
  const [securityAnalysis, setSecurityAnalysis] = useState<SecurityResult | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [simulationBusy, setSimulationBusy] = useState(false);
  const [costBusy, setCostBusy] = useState(false);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [costStatus, setCostStatus] = useState<string | null>(null);
  const [securityStatus, setSecurityStatus] = useState<string | null>(null);
  const [peakRps, setPeakRps] = useState(1000);
  const [durationS, setDurationS] = useState(60);
  const [chaosKills, setChaosKills] = useState<Record<string, boolean>>({});
  const [chaosLatencyMs, setChaosLatencyMs] = useState<Record<string, number>>({});

  const chaosEvents = useMemo<ChaosEvent[]>(() => {
    const events: ChaosEvent[] = [];
    for (const [nodeId, killed] of Object.entries(chaosKills)) {
      if (killed) events.push({ type: 'kill_node', node_id: nodeId });
    }
    for (const [nodeId, ms] of Object.entries(chaosLatencyMs)) {
      const v = Number(ms);
      if (Number.isFinite(v) && v > 0) events.push({ type: 'network_latency', node_id: nodeId, latency_ms: v });
    }
    return events;
  }, [chaosKills, chaosLatencyMs]);

  const pendingRef = useRef<PendingRun | null>(null);
  const splitDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const runIdRef = useRef<string>('');
  const pollTimerRef = useRef<number | null>(null);
  const tickTimerRef = useRef<number | null>(null);
  const generationRef = useRef(0);
  const documentRequestRef = useRef(0);
  const pollRef = useRef<() => Promise<void>>(async () => {});
  const securityPollTimerRef = useRef<number | null>(null);
  const securityJobRef = useRef<string | null>(null);
  const activeChatRunRef = useRef<ActiveChatRun | null>(null);
  const refactorRunningRef = useRef(false);
  const refactorDraftRef = useRef<ArchitectureDraft | null>(null);
  const chatMessagesRef = useRef<HTMLDivElement>(null);
  const chatMessagesStateRef = useRef<ChatMessage[]>(restored?.chatMessages ?? []);
  const sendChatMessageRef = useRef<(text: string) => void>(() => {});
  const sidebarMenuRef = useRef<HTMLDivElement>(null);
  const canvasGraphRef = useRef<CanvasGraphSnapshot | null>(null);
  const undoStackRef = useRef<Array<{ draft: ArchitectureDraft; positions: Record<string, { x: number; y: number }> }>>([]);
  const redoStackRef = useRef<Array<{ draft: ArchitectureDraft; positions: Record<string, { x: number; y: number }> }>>([]);
  const restoredLayoutRef = useRef(false);

  const captureCanvasGraph = useCallback((snapshot: CanvasGraphSnapshot): void => {
    canvasGraphRef.current = snapshot;
  }, []);

  // Keep the snapshot fresh even while a dashboard tab unmounts the canvas.
  useEffect(() => {
    canvasGraphRef.current = canvasGraphSnapshot(committed.layout, committed.entry.draft, positions);
  }, [committed, positions]);

  const locked = pending !== null;
  const entry = committed.entry;
  chatMessagesStateRef.current = chatMessages;

  useEffect(() => {
    if (!sidebarMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (sidebarMenuRef.current?.contains(event.target as Node)) return;
      setSidebarMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [sidebarMenuOpen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const container = chatMessagesRef.current;
    if (container !== null) container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [chatMessages]);

  useEffect(() => {
    if (restoredLayoutRef.current) return;
    restoredLayoutRef.current = true;
    const draft = restored?.draft;
    if (!draft || draft.components.length === 0) return;
    const requestId = ++documentRequestRef.current;
    void layoutArchitecture(draft).then((nextLayout) => {
      if (documentRequestRef.current !== requestId) return;
      setCommitted((current) => ({ ...current, layout: nextLayout, entry: { ...current.entry, draft, label: draft.title || current.entry.label } }));
      setFitNonce((v) => v + 1);
    }).catch(() => { /* keep restored draft; layout can be retried by editing */ });
  }, [restored]);

  useEffect(() => {
    const syncedSessions = (() => {
      const exists = chatSessions.some((s) => s.id === activeChatId);
      const base = exists ? chatSessions : [{ id: activeChatId, title: chatTitle(chatMessages, 'New chat'), updatedAt: new Date().toISOString(), messages: chatMessages }, ...chatSessions];
      return base.map((s) => s.id === activeChatId
        ? { ...s, title: s.title?.trim() || chatTitle(chatMessages, 'New chat'), updatedAt: new Date().toISOString(), messages: chatMessages, draft: entry.draft, positions }
        : s).slice(0, MAX_CHAT_SESSIONS);
    })();
    const snapshot: WorkspaceSnapshot = {
      version: 1,
      draft: entry.draft,
      positions,
      chatMessages,
      chatSessions: syncedSessions,
      activeChatId,
      checkpoints,
      theme,
      sidebarWidth,
    };
    const timer = window.setTimeout(() => saveWorkspaceSnapshot(snapshot), 300);
    return () => window.clearTimeout(timer);
  }, [entry.draft, positions, chatMessages, chatSessions, activeChatId, checkpoints, theme, sidebarWidth]);

  useEffect(() => {
    setChatSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === activeChatId);
      const now = new Date().toISOString();
      if (idx < 0) return [{ id: activeChatId, title: chatTitle(chatMessages, 'New chat'), updatedAt: now, messages: chatMessages, draft: entry.draft, positions }, ...prev].slice(0, MAX_CHAT_SESSIONS);
      const cur = prev[idx];
      if (cur.messages === chatMessages && cur.draft === entry.draft && cur.positions === positions) return prev;
      const next = [...prev];
      next[idx] = { ...cur, title: cur.title?.trim() || chatTitle(chatMessages, 'New chat'), updatedAt: now, messages: chatMessages, draft: entry.draft, positions };
      return next;
    });
  }, [activeChatId, chatMessages, entry.draft, positions]);



  const updatePending = useCallback((next: PendingRun | null): void => {
    pendingRef.current = next;
    setPending(next);
  }, []);

  // Analysis is intentionally outside WorkspaceSnapshot: it must never leak
  // between chat sessions, restored checkpoints or a newly committed draft.
  const clearAnalysis = useCallback((): void => {
    if (securityPollTimerRef.current !== null) {
      window.clearTimeout(securityPollTimerRef.current);
      securityPollTimerRef.current = null;
    }
    securityJobRef.current = null;
    setSimulation(null);
    setCostAnalysis(null);
    setSecurityAnalysis(null);
    setAnalysisError(null);
    setCostBusy(false);
    setSecurityBusy(false);
    setCostStatus(null);
    setSecurityStatus(null);
  }, []);

  useEffect(() => {
    if (!refactorRunningRef.current && entry.draft !== refactorDraftRef.current) clearAnalysis();
  }, [entry.draft, clearAnalysis]);

  const updateChatMessage = useCallback((id: string, patch: Partial<ChatMessage>): void => {
    setChatMessages((messages) => messages.map((message) =>
      message.id === id ? { ...message, ...patch } : message,
    ));
  }, []);

  const stopTimers = useCallback((): void => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
  }, []);

  const stopSecurityPoll = useCallback((): void => {
    if (securityPollTimerRef.current !== null) {
      window.clearTimeout(securityPollTimerRef.current);
      securityPollTimerRef.current = null;
    }
    securityJobRef.current = null;
  }, []);

  const pollSecurityJob = useCallback(async (jobId: string): Promise<void> => {
    if (securityJobRef.current !== jobId) return;
    try {
      const response = await getSecurityAnalysis(jobId);
      if (securityJobRef.current !== jobId) return;
      if (response.state === 'queued' || response.state === 'running') {
        setSecurityStatus('Scanning graph for vulnerabilities...');
        if (securityPollTimerRef.current !== null) window.clearTimeout(securityPollTimerRef.current);
        securityPollTimerRef.current = window.setTimeout(() => void pollSecurityJob(jobId), POLL_INTERVAL_MS);
        return;
      }
      stopSecurityPoll();
      setSecurityBusy(false);
      setSecurityStatus(null);
      if (response.state === 'succeeded' && response.result) {
        setSecurityAnalysis(response.result);
        setAnalysisError(null);
        setDashboardTab('security');
        setSelection(null);
        return;
      }
      setAnalysisError(response.error?.message ?? 'The security analysis failed. The diagram was not changed.');
    } catch (cause) {
      stopSecurityPoll();
      setSecurityBusy(false);
      setSecurityStatus(null);
      setAnalysisError(analysisErrorMessage(cause));
    }
  }, [stopSecurityPoll]);

  const applyUnifiedAnalysis = useCallback((result: AnalyzeAllResult): void => {
    setSimulation(result.simulation);
    setCostAnalysis(result.cost);
    setSecurityAnalysis(result.security);
    setAnalysisError(null);
  }, []);

  const runUnifiedAnalysis = useCallback(async (
    draft: ArchitectureDraft,
    focusTab: DashboardTab | null = 'simulation',
  ): Promise<AnalyzeAllResult | null> => {
    stopSecurityPoll();
    setSimulationBusy(true);
    setCostBusy(true);
    setSecurityBusy(true);
    setCostStatus('Fetching live AWS prices...');
    setSecurityStatus('Scanning graph for vulnerabilities...');
    setAnalysisError(null);
    try {
      const result = await analyzeAllApi(draft, peakRps, durationS, chaosEvents, 1);
      applyUnifiedAnalysis(result);
      if (focusTab !== null) {
        setDashboardTab(focusTab);
        setSelection(null);
      }
      return result;
    } catch (cause) {
      setAnalysisError(analysisErrorMessage(cause));
      return null;
    } finally {
      setSimulationBusy(false);
      setCostBusy(false);
      setSecurityBusy(false);
      setCostStatus(null);
      setSecurityStatus(null);
    }
  }, [applyUnifiedAnalysis, chaosEvents, durationS, peakRps, stopSecurityPoll]);

  const finishRun = useCallback((): void => {
    stopTimers();
    updatePending(null);
  }, [stopTimers, updatePending]);

  const failRun = useCallback((code: RunErrorCode, message?: string): void => {
    generationRef.current += 1;
    setRunError({ code, message: message ?? errorMessage(code) });
    const activeChatRun = activeChatRunRef.current;
    if (activeChatRun !== null) {
      updateChatMessage(activeChatRun.assistantId, {
        status: 'failed',
        text: 'I couldn’t complete that change. The current diagram is unchanged.',
      });
      activeChatRunRef.current = null;
    }
    finishRun();
  }, [finishRun, updateChatMessage]);

  const schedulePoll = useCallback((): void => {
    if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
    pollTimerRef.current = window.setTimeout(() => void pollRef.current(), POLL_INTERVAL_MS);
  }, []);

  const poll = useCallback(async (): Promise<void> => {
    pollTimerRef.current = null;
    const runId = runIdRef.current;
    const mine = generationRef.current;
    if (runId === '' || pendingRef.current === null) return;

    let response: GetRunResponse;
    try {
      response = await getRun(runId);
    } catch {
      if (generationRef.current === mine) failRun('connection_lost');
      return;
    }
    if (generationRef.current !== mine || pendingRef.current === null) return;

    if (response.state === 'queued' || response.state === 'running') {
      updatePending({
        id: runId,
        state: response.state,
        elapsedMs: response.elapsed_ms,
        maxRunSeconds: response.max_run_seconds,
      });
      schedulePoll();
      return;
    }
    if (response.state === 'failed' || response.state === 'timeout') {
      failRun(normalizeErrorCode(response.error?.code));
      return;
    }
    if (response.state !== 'succeeded' || !isValidRunResult(response.result)) {
      failRun('schema_invalid');
      return;
    }

    const payload: RunResult = response.result;
    // Builder Agent output gets the pinned simulation attributes without
    // touching its issues or validator metadata.
    const enriched: RunResult = {
      ...payload,
      draft: normalizeDraftForAnalysis(withSimulationDefaults(payload.draft)),
    };
    if (!enriched.draft.components || enriched.draft.components.length === 0) {
      console.error('[builder] empty nodes/components in generation result', JSON.stringify(payload));
      generationRef.current += 1;
      setRunError({ code: 'schema_invalid', message: 'The AI returned a diagram with no nodes/edges.' });
      const activeChatRun = activeChatRunRef.current;
      if (activeChatRun !== null) {
        updateChatMessage(activeChatRun.assistantId, {
          status: 'failed',
          activity: 'design',
          text: 'Failed to render the diagram. The AI returned an empty diagram (no nodes/edges).',
        });
        activeChatRunRef.current = null;
      }
      finishRun();
      return;
    }
    try {
      const layout = await layoutArchitecture(enriched.draft);
      if (generationRef.current !== mine) return;
      setPositions({});
      setCommitted(prepareCommit(enriched, layout));
      setSelection(null);
      setFitNonce((value) => value + 1);
      const activeChatRun = activeChatRunRef.current;
      if (activeChatRun !== null) {
        updateChatMessage(activeChatRun.assistantId, {
          status: 'complete',
          text: activeChatRun.intent === 'update'
            ? 'Done. I updated the existing diagram on the canvas.'
            : 'Done. Your system design is on the canvas.',
        });
        activeChatRunRef.current = null;
      }
      generationRef.current += 1;
      finishRun();
    } catch {
      if (generationRef.current === mine) failRun('internal_error', LAYOUT_FAILURE_MESSAGE);
    }
  }, [failRun, finishRun, schedulePoll, updateChatMessage, updatePending]);
  pollRef.current = poll;

  const submit = useCallback(async (prompt: string): Promise<void> => {
    if (pendingRef.current !== null) return;
    const mine = generationRef.current + 1;
    generationRef.current = mine;
    runIdRef.current = '';
    setRunError(null);
    setLayoutError(null);
    setSelection(null);
    updatePending({ id: '', state: 'running', elapsedMs: 0, maxRunSeconds: 0 });

    let created;
    try {
      created = await createRun(prompt);
    } catch (cause) {
      if (generationRef.current !== mine) return;
      if (cause instanceof ApiRequestError) {
        const code = normalizeErrorCode(cause.code);
        failRun(code, code === 'internal_error' ? cause.message : undefined);
      } else failRun('connection_lost');
      return;
    }
    if (generationRef.current !== mine) return;

    runIdRef.current = created.run_id;
    updatePending({ id: created.run_id, state: 'running', elapsedMs: 0, maxRunSeconds: created.max_run_seconds });
    tickTimerRef.current = window.setInterval(() => {
      const current = pendingRef.current;
      if (current !== null) updatePending({ ...current, elapsedMs: current.elapsedMs + ELAPSED_TICK_MS });
    }, ELAPSED_TICK_MS);
    await pollRef.current();
  }, [failRun, updatePending]);

  const pushHistory = useCallback((): void => {
    undoStackRef.current = [...undoStackRef.current.slice(-49), { draft: entry.draft, positions: { ...positions } }];
    redoStackRef.current = [];
    setHistoryTick((v) => v + 1);
  }, [entry.draft, positions]);

  const commitStructure = useCallback((draft: ArchitectureDraft, select?: Selection, recordHistory = true): Promise<void> => {
    if (pendingRef.current !== null) return Promise.resolve();
    if (recordHistory) pushHistory();
    const request = ++documentRequestRef.current;
    const previousEntry = committed.entry;
    setLayoutError(null);
    return layoutArchitecture(draft).then((layout) => {
      if (request !== documentRequestRef.current) return;
      setCommitted({
        entry: {
          ...previousEntry,
          label: draft.title,
          draft,
          issues: { ...previousEntry.issues, fixture: 'edited canvas', issues: [] },
        },
        layout: layoutWithPositions(layout, positions),
      });
      if (select !== undefined) setSelection(select);
      setFitNonce((value) => value + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not lay out this change.');
    });
  }, [committed.entry, positions, pushHistory]);

  const undo = useCallback((): void => {
    if (pendingRef.current !== null) return;
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push({ draft: entry.draft, positions: { ...positions } });
    setHistoryTick((v) => v + 1);
    const request = ++documentRequestRef.current;
    setLayoutError(null);
    void layoutArchitecture(prev.draft).then((layout) => {
      if (request !== documentRequestRef.current) return;
      setCommitted((current) => ({
        entry: { ...current.entry, draft: prev.draft, label: prev.draft.title, issues: { ...current.entry.issues, fixture: 'edited canvas', issues: [] } },
        layout: layoutWithPositions(layout, prev.positions),
      }));
      setPositions(prev.positions);
      setSelection(null);
      setFitNonce((v) => v + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not undo this change.');
    });
  }, [entry.draft, positions]);

  const redo = useCallback((): void => {
    if (pendingRef.current !== null) return;
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push({ draft: entry.draft, positions: { ...positions } });
    setHistoryTick((v) => v + 1);
    const request = ++documentRequestRef.current;
    setLayoutError(null);
    void layoutArchitecture(next.draft).then((layout) => {
      if (request !== documentRequestRef.current) return;
      setCommitted((current) => ({
        entry: { ...current.entry, draft: next.draft, label: next.draft.title, issues: { ...current.entry.issues, fixture: 'edited canvas', issues: [] } },
        layout: layoutWithPositions(layout, next.positions),
      }));
      setPositions(next.positions);
      setSelection(null);
      setFitNonce((v) => v + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not redo this change.');
    });
  }, [entry.draft, positions]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) { event.preventDefault(); undo(); }
      else if (key === 'y' || (key === 'z' && event.shiftKey)) { event.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redo, undo]);

  const connectComponents = useCallback((source: string, target: string): void => {
    const { draft, id: requirementId } = canvasRequirement(entry.draft);
    if ((draft.connections ?? []).some((item) => item.from === source && item.to === target)) return;
    const id = nextId('cnx', (draft.connections ?? []).map((item) => item.id));
    const connection: Connection = {
      id,
      from: source,
      to: target,
      type: 'sync',
      label: 'Request',
      technology: null,
      requirement_refs: [requirementId],
      assumed: false,
      rationale: null,
    };
    commitStructure({ ...draft, connections: [...(draft.connections ?? []), connection] }, { kind: 'edge', id });
  }, [commitStructure, entry.draft]);

  const updateComponent = useCallback((id: string, patch: Partial<Component>): void => {
    setCommitted((current) => {
      const draft = { ...current.entry.draft, components: current.entry.draft.components.map((item) => item.id === id ? { ...item, ...patch } : item) };
      return {
        entry: { ...current.entry, draft, issues: { ...current.entry.issues, issues: [] } },
        layout: refreshLayoutData(current.layout, draft),
      };
    });
  }, []);

  const updateConnection = useCallback((id: string, patch: Partial<Connection>): void => {
    setCommitted((current) => {
      const draft = { ...current.entry.draft, connections: (current.entry.draft.connections ?? []).map((item) => item.id === id ? { ...item, ...patch } : item) };
      return {
        entry: { ...current.entry, draft, issues: { ...current.entry.issues, issues: [] } },
        layout: refreshLayoutData(current.layout, draft),
      };
    });
  }, []);

  const updateGroup = useCallback((id: string, patch: Partial<Group>): void => {
    setCommitted((current) => {
      const draft = { ...current.entry.draft, groups: (current.entry.draft.groups ?? []).map((item) => item.id === id ? { ...item, ...patch } : item) };
      return { entry: { ...current.entry, draft }, layout: refreshLayoutData(current.layout, draft) };
    });
  }, []);

  const deleteSelection = useCallback((target: Exclude<Selection, null>): void => {
    const draft = entry.draft;
    let next = draft;
    if (target.kind === 'component') {
      next = {
        ...draft,
        components: draft.components.filter((item) => item.id !== target.id),
        connections: (draft.connections ?? []).filter((item) => item.from !== target.id && item.to !== target.id),
        groups: (draft.groups ?? []).map((group) => ({ ...group, members: group.members.filter((id) => id !== target.id) })).filter((group) => group.members.length > 0),
      };
    } else if (target.kind === 'edge') {
      next = { ...draft, connections: (draft.connections ?? []).filter((item) => item.id !== target.id) };
    } else {
      next = { ...draft, groups: (draft.groups ?? []).filter((item) => item.id !== target.id).map((group) => group.parent_id === target.id ? { ...group, parent_id: null } : group) };
    }
    setPositions((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== target.id)));
    setSelection(null);
    commitStructure(next);
  }, [commitStructure, entry.draft]);
  const deleteMany = useCallback((targets: Array<Exclude<Selection, null>>): void => {
    if (targets.length === 0) return;
    let next = entry.draft;
    const removed = new Set<string>();
    for (const target of targets) {
      if (target.kind === 'component') {
        removed.add(target.id);
        next = {
          ...next,
          components: next.components.filter((item) => item.id !== target.id),
          connections: (next.connections ?? []).filter((item) => item.from !== target.id && item.to !== target.id),
          groups: (next.groups ?? []).map((g) => ({ ...g, members: g.members.filter((id) => id !== target.id) })),
        };
      } else if (target.kind === 'edge') {
        next = { ...next, connections: (next.connections ?? []).filter((item) => item.id !== target.id) };
      } else {
        next = { ...next, groups: (next.groups ?? []).filter((item) => item.id !== target.id).map((g) => g.parent_id === target.id ? { ...g, parent_id: null } : g) };
      }
    }
    next = { ...next, groups: (next.groups ?? []).filter((g) => g.members.length > 0) };
    if (removed.size > 0) setPositions((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !removed.has(id))));
    setSelection(null);
    commitStructure(next);
  }, [commitStructure, entry.draft]);

  const reconnectEdge = useCallback((edgeId: string, source: string, target: string): void => {
    if (source === target) return;
    const draft = entry.draft;
    const next = { ...draft, connections: (draft.connections ?? []).map((c) => c.id === edgeId ? { ...c, from: source, to: target } : c) };
    commitStructure(next, { kind: 'edge', id: edgeId });
  }, [commitStructure, entry.draft]);

  const duplicateSelected = useCallback((ids: string[]): void => {
    if (ids.length === 0) return;
    const draft = entry.draft;
    const idMap = new Map<string, string>();
    const components = [...draft.components];
    const used = new Set([...components.map((c) => c.id), ...(draft.connections ?? []).map((c) => c.id), ...(draft.groups ?? []).map((g) => g.id)]);
    const takeId = (prefix: string) => { let i = 1; let id = `${prefix}_${i}`; while (used.has(id)) id = `${prefix}_${++i}`; used.add(id); return id; };
    const newPositions = { ...positions };
    for (const id of ids) {
      const src = components.find((c) => c.id === id);
      if (!src) continue;
      const nid = takeId('cmp');
      idMap.set(id, nid);
      components.push({ ...src, id: nid, name: `${src.name} copy` });
      const p = positions[id] ?? committed.layout.nodes.find((n) => n.id === id);
      const base = p ? { x: (p as any).x ?? 0, y: (p as any).y ?? 0 } : { x: 0, y: 0 };
      newPositions[nid] = { x: base.x + 40, y: base.y + 40 };
    }
    const connections = [...(draft.connections ?? [])];
    for (const c of draft.connections ?? []) {
      if (idMap.has(c.from) && idMap.has(c.to)) {
        const nid = takeId('cnx');
        connections.push({ ...c, id: nid, from: idMap.get(c.from)!, to: idMap.get(c.to)! });
      }
    }
    setPositions(newPositions);
    commitStructure({ ...draft, components, connections }, idMap.size === 1 ? { kind: 'component', id: [...idMap.values()][0] } : undefined);
  }, [commitStructure, entry.draft, positions, committed.layout.nodes]);

  const alignSelected = useCallback((mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-h' | 'distribute-v', ids: string[]): void => {
    const nodes = ids.map((id) => {
      const n = committed.layout.nodes.find((x) => x.id === id && x.kind === 'component');
      const pos = positions[id];
      if (!n) return null;
      return { id, x: pos?.x ?? n.x, y: pos?.y ?? n.y, w: n.width, h: n.height };
    }).filter(Boolean) as Array<{ id: string; x: number; y: number; w: number; h: number }>;
    if (nodes.length < 2) return;
    const minX = Math.min(...nodes.map((n) => n.x));
    const maxX = Math.max(...nodes.map((n) => n.x + n.w));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxY = Math.max(...nodes.map((n) => n.y + n.h));
    const cx = (minX + maxX) / 2; const cy = (minY + maxY) / 2;
    const next = { ...positions };
    if (mode === 'left') nodes.forEach((n) => { next[n.id] = { x: minX, y: n.y }; });
    else if (mode === 'right') nodes.forEach((n) => { next[n.id] = { x: maxX - n.w, y: n.y }; });
    else if (mode === 'center') nodes.forEach((n) => { next[n.id] = { x: cx - n.w / 2, y: n.y }; });
    else if (mode === 'top') nodes.forEach((n) => { next[n.id] = { x: n.x, y: minY }; });
    else if (mode === 'bottom') nodes.forEach((n) => { next[n.id] = { x: n.x, y: maxY - n.h }; });
    else if (mode === 'middle') nodes.forEach((n) => { next[n.id] = { x: n.x, y: cy - n.h / 2 }; });
    else if (mode === 'distribute-h') {
      const sorted = [...nodes].sort((a, b) => a.x - b.x);
      const totalW = sorted.reduce((s, n) => s + n.w, 0);
      const gap = sorted.length > 1 ? (maxX - minX - totalW) / (sorted.length - 1) : 0;
      let x = minX;
      sorted.forEach((n) => { next[n.id] = { x, y: n.y }; x += n.w + gap; });
    } else if (mode === 'distribute-v') {
      const sorted = [...nodes].sort((a, b) => a.y - b.y);
      const totalH = sorted.reduce((s, n) => s + n.h, 0);
      const gap = sorted.length > 1 ? (maxY - minY - totalH) / (sorted.length - 1) : 0;
      let y = minY;
      sorted.forEach((n) => { next[n.id] = { x: n.x, y }; y += n.h + gap; });
    }
    setPositions(next);
  }, [committed.layout.nodes, positions]);

  const updatePosition = useCallback((id: string, position: { x: number; y: number }): void => {
    setPositions((current) => ({ ...current, [id]: position }));
  }, []);

  const startSidebarResize = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (sidebarCollapsed) return;
    splitDragRef.current = { startX: event.clientX, startWidth: sidebarWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [sidebarCollapsed, sidebarWidth]);

  const onSidebarResize = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    const drag = splitDragRef.current;
    if (!drag) return;
    const next = Math.min(Math.min(560, Math.round(window.innerWidth * 0.72)), Math.max(320, drag.startWidth + (event.clientX - drag.startX)));
    setSidebarWidth(next);
  }, []);

  const endSidebarResize = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (!splitDragRef.current) return;
    splitDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const persistActiveChat = useCallback((msgs: ChatMessage[] = chatMessagesStateRef.current) => {
    setChatSessions((prev) => {
      const exists = prev.some((s) => s.id === activeChatId);
      const base = exists ? prev : [{ id: activeChatId, title: 'New chat', updatedAt: new Date().toISOString(), messages: [], draft: entry.draft, positions }, ...prev];
      return base.map((s) => s.id === activeChatId
        ? { ...s, title: s.title?.trim() || chatTitle(msgs, 'New chat'), updatedAt: new Date().toISOString(), messages: msgs, draft: entry.draft, positions }
        : s).slice(0, MAX_CHAT_SESSIONS);
    });
  }, [activeChatId, entry.draft, positions]);

  const resetWorkspace = useCallback((): void => {
    const msgs = chatMessagesStateRef.current;
    persistActiveChat(msgs);
    const id = newChatSessionId();
    const blank = blankDocument();
    const session: ChatSession = {
      id,
      title: 'New chat',
      updatedAt: new Date().toISOString(),
      messages: [],
      draft: blank.entry.draft,
      positions: {},
    };
    setChatSessions((prev) => [session, ...prev.filter((s) => s.id !== id)].slice(0, MAX_CHAT_SESSIONS));
    setActiveChatId(id);
    setChatMessages([]);
    setChatHistoryOpen(false);
    setPendingProposal(null);
    setPlanStep('idle');
    activeChatRunRef.current = null;
    refactorDraftRef.current = null;
    clearAnalysis();
    canvasGraphRef.current = null;
    documentRequestRef.current += 1;
    generationRef.current += 1;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryTick((v) => v + 1);
    setCommitted(blank);
    setPositions({});
    setSelection(null);
    setRunError(null);
    setLayoutError(null);
    setFitNonce((value) => value + 1);
    setCanvasClearNonce((value) => value + 1);
  }, [clearAnalysis, persistActiveChat]);

  const startNewChat = resetWorkspace;

  const switchToChat = useCallback((id: string): void => {
    if (id === activeChatId) { setChatHistoryOpen(false); return; }
    const msgs = chatMessagesStateRef.current;
    const curDraft = entry.draft;
    const curPositions = positions;
    setChatSessions((prev) => {
      const exists = prev.some((s) => s.id === activeChatId);
      const base = exists ? prev : [{ id: activeChatId, title: 'New chat', updatedAt: new Date().toISOString(), messages: [], draft: curDraft, positions: curPositions }, ...prev];
      const synced = base.map((s) => s.id === activeChatId
        ? { ...s, title: s.title?.trim() || chatTitle(msgs, 'New chat'), updatedAt: new Date().toISOString(), messages: msgs, draft: curDraft, positions: curPositions }
        : s);
      const target = synced.find((s) => s.id === id);
      if (target) {
        setChatMessages(target.messages);
        if (target.draft) {
          const requestId = ++documentRequestRef.current;
          setPositions(target.positions ?? {});
          void layoutArchitecture(target.draft).then((nextLayout) => {
            if (documentRequestRef.current !== requestId) return;
            setCommitted((current) => ({ ...current, layout: nextLayout, entry: { ...current.entry, draft: target.draft as ArchitectureDraft, label: (target.draft as ArchitectureDraft).title || current.entry.label } }));
            setFitNonce((v) => v + 1);
          }).catch(() => { /* ignore */ });
        }
      }
      return synced.slice(0, MAX_CHAT_SESSIONS);
    });
    setActiveChatId(id);
    setChatHistoryOpen(false);
    setPendingProposal(null);
    setPlanStep('idle');
    activeChatRunRef.current = null;
    clearAnalysis();
  }, [activeChatId, entry.draft, positions, clearAnalysis]);

  const renameChat = useCallback((id: string, title: string) => {
    const next = title.trim().slice(0, 80);
    if (!next) return;
    setChatSessions((prev) => prev.map((s) => s.id === id ? { ...s, title: next, updatedAt: new Date().toISOString() } : s));
  }, []);

  const togglePinChat = useCallback((id: string) => {
    setChatSessions((prev) => prev.map((s) => s.id === id ? { ...s, pinned: !s.pinned } : s));
  }, []);

  const deleteChat = useCallback((id: string): void => {
    if (!window.confirm('Delete this chat? This cannot be undone.')) return;
    setChatSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (id === activeChatId) {
        const next = remaining[0] ?? { id: newChatSessionId(), title: 'New chat', updatedAt: new Date().toISOString(), messages: [], draft: entry.draft, positions };
        const nextList = remaining.some((s) => s.id === next.id) ? remaining : [next, ...remaining];
        setActiveChatId(next.id);
        setChatMessages(next.messages);
        if (next.draft) {
          const requestId = ++documentRequestRef.current;
          setPositions(next.positions ?? {});
          void layoutArchitecture(next.draft).then((nextLayout) => {
            if (documentRequestRef.current !== requestId) return;
            setCommitted((current) => ({ ...current, layout: nextLayout, entry: { ...current.entry, draft: next.draft as ArchitectureDraft, label: (next.draft as ArchitectureDraft).title || current.entry.label } }));
            setFitNonce((v) => v + 1);
          }).catch(() => {});
        }
        setPendingProposal(null);
        setPlanStep('idle');
        activeChatRunRef.current = null;
        clearAnalysis();
        return nextList.slice(0, MAX_CHAT_SESSIONS);
      }
      return remaining;
    });
  }, [activeChatId, entry.draft, positions, clearAnalysis]);

  const resetDocument = resetWorkspace;

  const selectFixture = useCallback((name: FixtureName): void => {
    const fixture = FIXTURES[name];
    if (!fixture) return;
    const request = ++documentRequestRef.current;
    setLayoutError(null);
    void layoutArchitecture(fixture.draft).then((layout) => {
      if (request !== documentRequestRef.current) return;
      setCommitted({ entry: fixture, layout });
      setPositions({});
      setSelection(null);
      setFitNonce((v) => v + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not load this file.');
    });
  }, []);

  const openDocument = useCallback(async (): Promise<void> => {
    const file = await openWorkspaceFile();
    if (!file || !file.draft || typeof file.draft !== 'object') return;
    startNewChat();
    const draft = file.draft as ArchitectureDraft;
    const nextPositions = (file.positions && typeof file.positions === 'object') ? file.positions : {};
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryTick((v) => v + 1);
    const request = ++documentRequestRef.current;
    setLayoutError(null);
    void layoutArchitecture(draft).then((layout) => {
      if (request !== documentRequestRef.current) return;
      setCommitted({
        entry: {
          name: 'live',
          label: draft.title || file.name || 'Loaded design',
          file: 'canvas',
          draft,
          issues: { fixture: 'canvas', rules_version: '1.1', issues: [] },
        },
        layout: layoutWithPositions(layout, nextPositions),
      });
      setPositions(nextPositions);
      setSelection(null);
      setFitNonce((v) => v + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not load this file.');
    });
  }, [startNewChat]);

  const createCheckpoint = useCallback(() => {
    const name = window.prompt('Checkpoint name:', `Checkpoint ${checkpoints.length + 1}`);
    if (name === null) return;
    const cp: DesignCheckpoint = { id: newId('ckpt'), name: name.trim() || `Checkpoint ${checkpoints.length + 1}`, createdAt: new Date().toISOString(), draft: entry.draft, positions };
    setCheckpoints((prev) => [cp, ...prev].slice(0, 30));
  }, [checkpoints.length, entry.draft, positions]);

  const restoreCheckpoint = useCallback((id: string) => {
    const cp = checkpoints.find((c) => c.id === id);
    if (!cp) return;
    pushHistory();
    clearAnalysis();
    const requestId = ++documentRequestRef.current;
    setPositions(cp.positions ?? {});
    void layoutArchitecture(cp.draft).then((nextLayout) => {
      if (documentRequestRef.current !== requestId) return;
      setCommitted((current) => ({ ...current, layout: nextLayout, entry: { ...current.entry, draft: cp.draft, label: cp.draft.title || current.entry.label } }));
      setFitNonce((v) => v + 1);
      setHistoryOpen(false);
    }).catch(() => {});
  }, [checkpoints, pushHistory, clearAnalysis]);

  const deleteCheckpoint = useCallback((id: string) => {
    if (!window.confirm('Delete this checkpoint?')) return;
    setCheckpoints((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const reloadLastValidState = useCallback(() => {
    clearAnalysis();
    if (undoStackRef.current.length > 0) {
      undo();
      return;
    }
    const checkpoint = checkpoints[0];
    if (checkpoint) {
      restoreCheckpoint(checkpoint.id);
      return;
    }
    const fallbackDraft = restored?.draft ?? blankDocument().entry.draft;
    const fallbackPositions = restored?.positions ?? {};
    pushHistory();
    const requestId = ++documentRequestRef.current;
    void layoutArchitecture(fallbackDraft).then((layout) => {
      if (documentRequestRef.current !== requestId) return;
      setCommitted((current) => ({
        ...current,
        entry: {
          ...current.entry,
          label: fallbackDraft.title || current.entry.label,
          draft: fallbackDraft,
          issues: { ...current.entry.issues, fixture: 'edited canvas', issues: [] },
        },
        layout: layoutWithPositions(layout, fallbackPositions),
      }));
      setPositions(fallbackPositions);
      setSelection(null);
      setFitNonce((v) => v + 1);
    }).catch((cause: unknown) => {
      setLayoutError(cause instanceof Error ? cause.message : 'Could not reload the last valid state.');
    });
  }, [clearAnalysis, undo, checkpoints, restoreCheckpoint, restored, pushHistory]);

  const applyTemplatePrompt = useCallback((prompt: string) => {
    setTemplatesOpen(false);
    sendChatMessageRef.current(prompt);
  }, []);

  const runImportSource = useCallback(() => {
    const text = importText.trim();
    if (!text) return;
    const kindLabel = { readme: 'README', openapi: 'OpenAPI spec', terraform: 'Terraform', 'docker-compose': 'docker-compose', 'repo-tree': 'repository tree', other: 'source' }[importKind];
    const prompt = `Generate an editable architecture diagram from this ${kindLabel}. Infer components, connections, groups, and technologies where clear. Keep it grounded in the source; mark assumptions when needed.\n\nSOURCE:\n${text.slice(0, 12000)}`;
    setImportOpen(false);
    setImportText('');
    sendChatMessageRef.current(prompt);
  }, [importText, importKind]);

  const runReview = useCallback(() => {
    if (entry.draft.components.length === 0) {
      setRunError({ code: 'internal_error', message: 'Add or generate an architecture first, then run review.' });
      return;
    }
    const prompt = 'Review this architecture for single points of failure, scaling risks, missing components, security gaps, and operational concerns. Be specific and grounded in the current diagram. Suggest actionable improvements as patch-style changes I can accept.';
    sendChatMessageRef.current(prompt);
  }, [entry.draft.components.length]);

  const acceptProposal = useCallback(() => {
    if (!pendingProposal) return;
    const { assistantId, operations, reply } = pendingProposal;
    setPlanStep('validating');
    try {
      const nextDraft = normalizeDraftForAnalysis(applyPatchOperations(entry.draft, operations));
      setPlanStep('applying');
      refactorDraftRef.current = nextDraft;
      clearAnalysis();
      void commitStructure(nextDraft).then(() => {
        void runUnifiedAnalysis(nextDraft, null);
      });
      setSelection(null);
      updateChatMessage(assistantId, { text: reply || 'Applied the update to the current diagram.', status: 'complete', activity: 'chat' });
      setPlanStep('done');
      window.setTimeout(() => setPlanStep('idle'), 1200);
    } catch (cause) {
      console.error('[Refactorer] accepting proposal failed', cause);
      updateChatMessage(assistantId, { text: 'Applying this edit safely failed. Your diagram was not changed.', status: 'failed', activity: 'chat' });
      setPlanStep('idle');
    }
    setPendingProposal(null);
  }, [pendingProposal, entry.draft, commitStructure, updateChatMessage, clearAnalysis, runUnifiedAnalysis]);

  const rejectProposal = useCallback(() => {
    if (!pendingProposal) return;
    updateChatMessage(pendingProposal.assistantId, { text: `${pendingProposal.reply}\n\n(Edit proposal rejected - diagram unchanged.)`, status: 'complete', activity: 'chat' });
    setPendingProposal(null);
    setPlanStep('idle');
  }, [pendingProposal, updateChatMessage]);

  const sendChatMessage = useCallback((text: string): void => {
    const userMessage: ChatMessage = {
      id: newId('chat'),
      role: 'user',
      text,
    };
    setRunError(null);
    setPendingProposal(null);
    const hasArchitecture = entry.draft.components.length > 0;
    const assistantId = newId('chat');
    setChatMessages((messages) => [...messages, userMessage, {
      id: assistantId,
      role: 'assistant',
      text: '',
      status: 'working',
      activity: 'chat',
    }]);

    const history: ChatTurn[] = [...chatMessages, userMessage]
      .slice(-8)
      .map((message) => ({ role: message.role, content: message.text.slice(0, 1200) }));

    setChatBusy(true);
    setPlanStep('classifying');
    void sendAssistant({
      message: text,
      messages: history,
      current_architecture: hasArchitecture ? entry.draft : null,
      canvas_graph: canvasGraphRef.current !== null && canvasGraphRef.current.nodes.length > 0
        ? canvasGraphRef.current
        : canvasGraphSnapshot(committed.layout, committed.entry.draft, positions),
      selected_id: selection?.id ?? null,
      selected_kind: selection?.kind === 'edge' ? 'connection' : (selection?.kind ?? null),
      simulation: simulation ?? null,
      security: securityAnalysis ?? null,
    })
      .then(async (response) => {
        setPlanStep('planning');
                const ops = Array.isArray(response.operations) ? response.operations : [];
        if ((response.kind === 'small_edit' || response.kind === 'review') && ops.length > 0) {
          if (!hasArchitecture) {
            setPlanStep('applying');
            try {
              const nextDraft = normalizeDraftForAnalysis(applyPatchOperations(entry.draft, ops));
              if (!nextDraft.components || nextDraft.components.length === 0) {
                console.error('[assist] auto-apply on empty canvas produced no components', JSON.stringify(response));
                updateChatMessage(assistantId, {
                  text: 'Failed to render the diagram. The AI returned an incomplete response (no diagram nodes/edges).',
                  status: 'failed',
                  activity: 'chat',
                });
                setPlanStep('idle');
                return;
              }
              refactorDraftRef.current = nextDraft;
              clearAnalysis();
              await commitStructure(nextDraft);
              setSelection(null);
              void runUnifiedAnalysis(nextDraft, null);
              updateChatMessage(assistantId, {
                text: response.reply || 'Done. I\'ve designed the system on the canvas.',
                status: 'complete',
                activity: 'chat',
              });
              setPlanStep('done');
              window.setTimeout(() => setPlanStep('idle'), 1200);
            } catch (cause) {
              console.error('[assist] auto-apply on empty canvas failed', cause);
              updateChatMessage(assistantId, {
                text: 'Applying this edit safely failed. Your diagram was not changed.',
                status: 'failed',
                activity: 'chat',
              });
              setPlanStep('idle');
            }
            return;
          }
          const summary = summarizePatchOperations(ops, entry.draft);
          setPendingProposal({ assistantId, reply: response.reply || 'Proposed update to the current diagram.', operations: ops, summary });
          updateChatMessage(assistantId, {
            text: response.reply || 'I have a proposed update to the current diagram.',
            status: 'complete',
            activity: 'chat',
          });
          setPlanStep('validating');
          return;
        }

        if (response.kind === 'major_redesign') {
          const intent: RunIntent = hasArchitecture ? 'update' : 'create';
          const prompt = response.redesign_prompt?.trim() || text;
          updateChatMessage(assistantId, {
            text: response.reply || (hasArchitecture ? 'I\'m redesigning the current diagram.' : 'I\'m designing the system.'),
            status: 'working',
            activity: 'design',
          });
          activeChatRunRef.current = { assistantId, intent };
          setPlanStep('applying');
          void submit(intent === 'update' ? buildUpdatePrompt(entry.draft, prompt) : prompt);
          return;
        }

        const opsCount = Array.isArray(response.operations) ? response.operations.length : 0;
        if (response.kind === 'small_edit' && opsCount === 0) {
          console.error('[assist] empty operations for small_edit', JSON.stringify(response));
          updateChatMessage(assistantId, {
            text: 'Failed to render the diagram. The AI returned an incomplete response (no diagram operations).',
            status: 'failed',
            activity: 'chat',
          });
          setPlanStep('idle');
          return;
        }

        if (response.kind !== 'chat' && response.kind !== 'review' && opsCount === 0) {
          console.error('[assist] missing nodes/operations', JSON.stringify(response));
          updateChatMessage(assistantId, {
            text: 'Failed to render the diagram. The AI returned invalid JSON.',
            status: 'failed',
            activity: 'chat',
          });
          setPlanStep('idle');
          return;
        }

        if (response.kind === 'chat' && opsCount === 0 && !hasArchitecture) {
          const reply = (response.reply || '').toLowerCase();
          const claimsBuild = /\b(i've added|i added|i've built|i built|i've designed|i designed|i've created|i created|here's the|here is the|diagram is ready|canvas is ready)\b/.test(reply);
          if (claimsBuild) {
            console.error('[assist] chat claimed build but no operations/nodes', JSON.stringify(response));
            updateChatMessage(assistantId, {
              text: 'Failed to render the diagram. The AI returned an incomplete response (no diagram nodes/edges).',
              status: 'failed',
              activity: 'chat',
            });
            setPlanStep('idle');
            return;
          }
        }

        updateChatMessage(assistantId, {
          text: response.reply || 'I can help with that.',
          status: 'complete',
          activity: 'chat',
        });
        setPlanStep('done');
        window.setTimeout(() => setPlanStep('idle'), 800);
      })
      .catch((cause: unknown) => {
        console.error('[assist] request failed', cause);
        updateChatMessage(assistantId, {
          text: cause instanceof AssistantJsonParseError
            ? cause.message
            : cause instanceof ApiRequestError
            ? `I couldn't get a reply: ${cause.message}`
            : cause instanceof Error && cause.message
              ? `I couldn't connect to the assistant. Your diagram was not changed. (${cause.message})`
              : `I couldn't connect to the assistant. Your diagram was not changed.`,
          status: 'failed',
          activity: 'chat',
        });
        setPlanStep('idle');
      })
      .finally(() => setChatBusy(false));
  }, [chatMessages, committed.layout, entry.draft, positions, selection, simulation, securityAnalysis, submit, updateChatMessage, runUnifiedAnalysis]);
  sendChatMessageRef.current = sendChatMessage;

  const runRefactorAgent = useCallback(async (): Promise<void> => {
    if (simulation === null || chatBusy || locked || refactorRunningRef.current) return;
    refactorRunningRef.current = true;

    const userMessage: ChatMessage = {
      id: newId('chat'),
      role: 'user',
      text: REFACTOR_PROMPT,
    };
    const assistantId = newId('chat');
    setRunError(null);
    setPendingProposal(null);
    setChatMessages((messages) => [...messages, userMessage, {
      id: assistantId,
      role: 'assistant',
      text: '',
      status: 'working',
      activity: 'chat',
    }]);
    const history: ChatTurn[] = [...chatMessages, userMessage]
      .slice(-8)
      .map((message) => ({ role: message.role, content: message.text.slice(0, 1200) }));

    setChatBusy(true);
    setRefactorBusy(true);
    setPlanStep('classifying');
    let baseDraft = entry.draft;
    let currentDraft = entry.draft;
    let currentSimulation = simulation;
    let currentSecurity = securityAnalysis;
    let accumulatedOps: any[] = [];
    let lastTradeOffText = '';
    let lastRejectionReason: string | null = null;
    let lastViolations: any[] = [];

    try {
      for (let attempt = 1; attempt <= REFACTOR_MAX_ATTEMPTS; attempt += 1) {
        setPlanStep('planning');
        updateChatMessage(assistantId, {
          text: 'Refactoring the design…',
          status: 'working',
          activity: 'chat',
        });
        const response = await sendAssistant({
          message:
            attempt === 1
              ? REFACTOR_PROMPT
              : lastRejectionReason !== null
                ? `Retry ${attempt}/${REFACTOR_MAX_ATTEMPTS}: The previous patch was rejected by Constitutional Arbitration: ${lastRejectionReason}. You MUST return a small_edit patch with operations. Do not return an empty patch. Generate a new patch that specifically addresses this rejection.`
                : `Retry ${attempt}/${REFACTOR_MAX_ATTEMPTS}: the previous refactor did not resolve the bottlenecks. You MUST return a small_edit patch with operations. Do not return an empty patch. Apply the computed graph surgery patch to the updated design.`,
          messages: history,
          current_architecture: currentDraft,
          canvas_graph: canvasGraphRef.current
            ?? canvasGraphSnapshot(committed.layout, currentDraft, positions),
          selected_id: selection?.id ?? null,
          selected_kind: selection?.kind === 'edge' ? 'connection' : (selection?.kind ?? null),
          simulation: currentSimulation,
          security: currentSecurity,
          intent: 'refactor',
          violations: lastViolations,
        });
        const ops2 = Array.isArray(response.operations) ? response.operations : [];
        if (ops2.length === 0) {
          if (response.kind === 'chat' && response.reply.trim().length > 0) {
            updateChatMessage(assistantId, {
              text: response.reply,
              status: 'complete',
              activity: 'chat',
            });
            setPlanStep('idle');
            return;
          }
          throw new Error('The assistant returned no patch operations.');
        }

        setPlanStep('validating');
        const judged = await arbitratePatchApi(
          currentDraft,
          response.operations,
          peakRps,
          durationS,
          chaosEvents,
          1,
        );
        if (!judged.accepted) {
          const rejection = judged.error ?? 'Patch rejected by Constitutional Arbitration.';
          setAnalysisError(rejection);
          lastRejectionReason = rejection;
          lastViolations = Array.isArray(judged.violations) ? judged.violations : [];
          // Reset to a clean base state; rejected ops must never contaminate the next attempt.
          accumulatedOps = [];
          currentDraft = baseDraft;
          currentSimulation = simulation;
          currentSecurity = securityAnalysis;
          if (attempt < REFACTOR_MAX_ATTEMPTS) {
            console.warn(`[Refactorer] attempt ${attempt}/${REFACTOR_MAX_ATTEMPTS} rejected: ${rejection}`, lastViolations);
            updateChatMessage(assistantId, {
              text: 'Refactoring the design…',
              status: 'working',
              activity: 'chat',
            });
            continue;
          }
          updateChatMessage(assistantId, {
            text: `${rejection} The diagram was not changed.`,
            status: 'failed',
            activity: 'chat',
          });
          setPlanStep('idle');
          return;
        }
        lastRejectionReason = null;
        lastViolations = [];
        currentSecurity = judged.after?.security ?? currentSecurity;

        const acceptedOps = [...accumulatedOps, ...ops2];
        const nextDraft = normalizeDraftForAnalysis(applyPatchOperations(baseDraft, acceptedOps));
        refactorDraftRef.current = nextDraft;
        setPlanStep('applying');
        await commitStructure(nextDraft);
        setSelection(null);

        const after = judged.after ?? await runUnifiedAnalysis(nextDraft, null);
        if (after === null) {
          throw new Error('Unified analysis failed after applying the patch.');
        }
        if (judged.after !== null) applyUnifiedAnalysis(judged.after);
        setDashboardTab('simulation');
        setSelection(null);

        const nextSimulation = after.simulation;
        const resolved = refactorResolved(currentSimulation, nextSimulation);
        baseDraft = nextDraft;
        currentDraft = nextDraft;
        accumulatedOps = [];
        currentSimulation = nextSimulation;
        currentSecurity = after.security;
        lastTradeOffText = judged.trade_off_summary !== null
          ? `Patch applied: ${judged.trade_off_summary.description}`
          : 'Patch applied.';

        if (resolved) {
          updateChatMessage(assistantId, {
            text: `${lastTradeOffText}\n\nRe-simulation succeeded: ${nextSimulation.validation?.health_score ?? 0}% health, ${nextSimulation.bottlenecks.length} bottleneck(s) remain.`,
            status: 'complete',
            activity: 'chat',
          });
          setPlanStep('done');
          window.setTimeout(() => setPlanStep('idle'), 1200);
          return;
        }

        if (attempt < REFACTOR_MAX_ATTEMPTS) {
          console.warn(`[Refactorer] attempt ${attempt}/${REFACTOR_MAX_ATTEMPTS} did not resolve bottlenecks (${nextSimulation.validation?.health_score ?? 0}% health, ${nextSimulation.bottlenecks.length} bottleneck(s))`);
          updateChatMessage(assistantId, {
            text: 'Refactoring the design…',
            status: 'working',
            activity: 'chat',
          });
        }
      }

      updateChatMessage(assistantId, {
        text: `${lastTradeOffText ? `${lastTradeOffText}\n\n` : ''}Refactor did not resolve the bottlenecks after ${REFACTOR_MAX_ATTEMPTS} attempts. The latest patch is on the canvas.`,
        status: 'failed',
        activity: 'chat',
      });
      setPlanStep('idle');
    } catch (cause) {
      console.error('[Refactorer] graph surgery failed', cause);
      updateChatMessage(assistantId, {
        text: cause instanceof Error && cause.message
          ? `Graph surgery failed: ${cause.message}`
          : 'Graph surgery failed. The diagram was not changed.',
        status: 'failed',
        activity: 'chat',
      });
      setPlanStep('idle');
    } finally {
      refactorRunningRef.current = false;
      setRefactorBusy(false);
      setChatBusy(false);
    }
  }, [
    applyUnifiedAnalysis, chatBusy, chaosEvents, locked, simulation, securityAnalysis, chatMessages, entry.draft,
    committed.layout, positions, selection, peakRps, durationS, commitStructure,
    updateChatMessage, runUnifiedAnalysis,
  ]);

  const handleRunSimulation = useCallback(async (): Promise<void> => {
    const draft = normalizeDraftForAnalysis(entry.draft);
    const validationError = validateDraftForAnalysis(draft);
    if (validationError) {
      setAnalysisError(`Invalid simulation request: ${validationError}`);
      setDashboardTab('simulation');
      return;
    }
    await runUnifiedAnalysis(draft, 'simulation');
  }, [entry.draft, runUnifiedAnalysis]);

  const handleRunCost = useCallback(async (): Promise<void> => {
    const draft = normalizeDraftForAnalysis(entry.draft);
    const validationError = validateDraftForAnalysis(draft);
    if (validationError) {
      setAnalysisError(`Invalid cost request: ${validationError}`);
      setDashboardTab('cost');
      return;
    }
    setCostBusy(true);
    setAnalysisError(null);
    setCostStatus('Fetching live AWS prices...');
    try {
      const result = await analyzeCostApi(draft, peakRps, durationS, 1);
      setCostAnalysis(result);
      setDashboardTab('cost');
      setSelection(null);
    } catch (cause) {
      setAnalysisError(analysisErrorMessage(cause));
    } finally {
      setCostBusy(false);
      setCostStatus(null);
    }
  }, [entry.draft, peakRps, durationS]);

  const handleRunSecurity = useCallback(async (): Promise<void> => {
    const draft = normalizeDraftForAnalysis(entry.draft);
    const validationError = validateDraftForAnalysis(draft);
    if (validationError) {
      setAnalysisError(`Invalid security request: ${validationError}`);
      setDashboardTab('security');
      return;
    }
    setSecurityBusy(true);
    setAnalysisError(null);
    setSecurityStatus('Scanning graph for vulnerabilities...');
    try {
      const started = await startSecurityAnalysis(draft);
      securityJobRef.current = started.job_id;
      setDashboardTab('security');
      setSelection(null);
      await pollSecurityJob(started.job_id);
    } catch (cause) {
      stopSecurityPoll();
      setSecurityBusy(false);
      setSecurityStatus(null);
      setAnalysisError(analysisErrorMessage(cause));
    }
  }, [entry.draft, pollSecurityJob, stopSecurityPoll]);

  function selectDashboardTab(tab: DashboardTab): void {
    setDashboardTab(tab);
    if (tab !== 'canvas') setSelection(null);
    if (tab === 'cost' && costAnalysis === null) void handleRunCost();
    if (tab === 'security' && securityAnalysis === null) void handleRunSecurity();
  }

  useEffect(() => () => {
    stopTimers();
    stopSecurityPoll();
  }, [stopTimers, stopSecurityPoll]);

  const validationChecks = simulation?.validation?.checks ?? [];
  const healthScore = simulation?.validation?.health_score ?? 0;
  const healthTone: MetricTone = simulation === null ? 'neutral' : healthScore >= 90 ? 'good' : healthScore >= 70 ? 'warn' : 'bad';
  const hasFixableIssues = simulation !== null && (
    simulation.bottlenecks.length > 0
    || validationChecks.some((check) => check.status === 'fail' && check.severity === 'critical')
  );

  const failedNodeIds = useMemo(() => {
    if (simulation === null) return [];
    const failed = new Set<string>(simulation.chaos_killed_node_ids ?? []);
    for (const b of simulation.bottlenecks ?? []) failed.add(b.component_id);
    for (const load of simulation.node_loads ?? []) {
      if (load.bottleneck) failed.add(load.component_id);
    }
    return [...failed];
  }, [simulation]);

  return (
    <div
      className="flex h-screen w-full overflow-hidden bg-gray-100 font-sans text-[13px] text-gray-900 antialiased dark:bg-[#111111] dark:text-white"
      data-theme={theme}
      data-fixture={entry.name}
    >
        <aside
          className="flex h-full shrink-0 flex-col overflow-hidden border-r border-gray-200 bg-white dark:border-white/10 dark:bg-[#1E1E1E]"
          data-testid="app-sidebar"
          style={{ width: sidebarCollapsed ? '3rem' : `${sidebarWidth}px`, minWidth: sidebarCollapsed ? '3rem' : '360px', maxWidth: sidebarCollapsed ? '3rem' : '560px' }}
        >
          {sidebarCollapsed ? (
            <div className="flex h-full w-12 flex-col items-center gap-2 py-3">
              <span className="grid h-7 w-7 place-items-center rounded-md border border-gray-200 bg-gray-50 text-[11px] font-semibold text-gray-900 dark:border-white/10 dark:bg-[#2A2A2A] dark:text-white" title="Paladin">P</span>
              <button
                type="button"
                data-testid="sidebar-toggle"
                aria-label="Expand sidebar"
                aria-expanded={false}
                title="Expand sidebar"
                onClick={() => setSidebarCollapsed(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white"
              >
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="New chat"
                title="New chat"
                onClick={startNewChat}
                disabled={chatBusy || locked}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <section id="architecture-chat" className="chat-sidebar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Architecture chat">
              <div className="relative shrink-0 border-b border-gray-200 px-3 dark:border-white/10">
                <div className="flex h-11 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="sidebar-toggle"
                    aria-label="Collapse sidebar"
                    aria-expanded={true}
                    title="Collapse sidebar"
                    onClick={() => setSidebarCollapsed(true)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white"
                  >
                    <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <h1 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold text-gray-900 dark:text-white" title={committed.layout.title}>
                    {committed.layout.title}
                  </h1>
                  <button
                    type="button"
                    onClick={startNewChat}
                    disabled={chatBusy || locked}
                    title="New chat"
                    aria-label="New chat"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setChatHistoryOpen((v) => !v)}
                    title="Chat history"
                    aria-label="Chat history"
                    aria-expanded={chatHistoryOpen}
                    className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white', chatHistoryOpen && 'bg-gray-100 text-gray-900 dark:bg-[#2A2A2A] dark:text-white')}
                  >
                    <History className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div className="relative shrink-0" ref={sidebarMenuRef}>
                    <button
                      type="button"
                      data-testid="sidebar-menu-button"
                      onClick={() => setSidebarMenuOpen((v) => !v)}
                      title="More options"
                      aria-label="More options"
                      aria-haspopup="menu"
                      aria-expanded={sidebarMenuOpen}
                      className={cn('inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white', sidebarMenuOpen && 'bg-gray-100 text-gray-900 dark:bg-[#2A2A2A] dark:text-white')}
                    >
                      <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                    </button>
                    {sidebarMenuOpen ? (
                      <div role="menu" aria-label="Sidebar options" className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-gray-200 bg-white p-1 shadow-lg dark:border-white/10 dark:bg-[#1E1E1E]">
                        <div className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 dark:text-zinc-500">File</div>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); resetDocument(); }}>New design</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); void openDocument(); }}>Open saved design</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); const suggested = committed.layout.title?.trim() || 'paladin-design'; const name = window.prompt('Save file as (local):', suggested); if (name === null) return; downloadWorkspaceFile(entry.draft, positions, name.trim() || suggested); }}>Save design (.json)</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); setImportOpen(true); }}>Import source</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); void copyPngToClipboard(committed.layout, theme); }}>Copy image</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); void downloadPng(committed.layout, theme); }}>Download PNG</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); void downloadWorkspaceBundle(committed.layout, theme, entry.draft, positions, committed.layout.title?.trim() || 'paladin-design'); }}>Export JSON + PNG</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); void navigator.clipboard.writeText(toMermaid(committed.layout)); }}>Copy as Mermaid</button>
                        <div className="my-1 border-t border-gray-100 dark:border-white/10" />
                        <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 dark:text-zinc-500">View</div>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); setOverviewNonce((value) => value + 1); }}>Fit canvas</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); setHistoryOpen((v) => !v); }}>Version history</button>
                        <div className="my-1 border-t border-gray-100 dark:border-white/10" />
                        <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 dark:text-zinc-500">Edit</div>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); runReview(); }}>Review architecture</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); createCheckpoint(); }}>Save checkpoint</button>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); reloadLastValidState(); }}>Reload last valid state</button>
                        <div className="my-1 border-t border-gray-100 dark:border-white/10" />
                        <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 dark:text-zinc-500">Appearance</div>
                        <button role="menuitem" className="flex min-h-7 w-full items-center rounded-md px-2 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-[#2A2A2A]" onClick={() => { setSidebarMenuOpen(false); setTheme((current) => current === 'light' ? 'dark' : 'light'); }}>{theme === 'light' ? 'Dark mode' : 'Light mode'}</button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              {chatHistoryOpen ? (
                <div className="chat-scrollbar chat-history mx-3 mt-2 max-h-52 overflow-y-auto rounded-lg border border-gray-200 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-[#252525]" aria-label="Chat history">
                  <div className="mb-2 flex items-center justify-between gap-2 text-[12px] font-medium text-gray-900 dark:text-white">
                    <strong>Chats</strong>
                    <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 dark:text-zinc-400 dark:hover:bg-[#333]" onClick={() => setChatHistoryOpen(false)} aria-label="Close chat history">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mb-2">
                    <Input className="h-8 text-[11px]" placeholder="Search chats..." value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {[...chatSessions]
                      .filter((s) => !chatSearch.trim() || (s.title || '').toLowerCase().includes(chatSearch.toLowerCase()) || s.messages.some((m) => m.text.toLowerCase().includes(chatSearch.toLowerCase())))
                      .sort((a, b) => (Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))) || (b.updatedAt || '').localeCompare(a.updatedAt || ''))
                      .map((session) => (
                        <div
                          key={session.id}
                          className={`flex items-stretch gap-1.5 rounded-lg border p-1.5 transition-colors ${session.id === activeChatId ? 'border-accent/40 bg-accent/10' : 'border-gray-200 bg-gray-50 hover:bg-gray-100 dark:border-white/10 dark:bg-[#252525] dark:hover:bg-[#333]'}`}
                        >
                          {renamingChatId === session.id ? (
                            <div className="flex w-full gap-1 p-0.5">
                              <Input
                                className="h-7 min-w-0 flex-1 text-[11px]"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') { renameChat(session.id, renameValue); setRenamingChatId(null); }
                                  if (e.key === 'Escape') setRenamingChatId(null);
                                }}
                                autoFocus
                              />
                              <Button type="button" variant="secondary" size="xs" onClick={() => { renameChat(session.id, renameValue); setRenamingChatId(null); }}>Save</Button>
                            </div>
                          ) : (
                            <>
                              <button type="button" className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md px-2 py-1 text-left hover:bg-gray-100 dark:hover:bg-[#333333]" onClick={() => switchToChat(session.id)}>
                                <span className="flex min-w-0 items-center gap-1 truncate text-[12px] font-medium text-gray-900 dark:text-white">
                                  {session.pinned ? <Star className="h-3 w-3 fill-warn text-warn" /> : null}
                                  <span className="truncate">{session.title || 'New chat'}</span>
                                </span>
                                <span className="text-[11px] text-gray-400 dark:text-zinc-500">
                                  {session.updatedAt ? new Date(session.updatedAt).toLocaleString() : ''}{session.draft ? ' · design attached' : ''}
                                </span>
                              </button>
                              <div className="flex shrink-0 items-center gap-1">
                                <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 dark:text-zinc-400 dark:hover:bg-[#333]" title="Pin/unpin" aria-label="Pin/unpin chat" onClick={(e) => { e.stopPropagation(); togglePinChat(session.id); }}>
                                  <Star className={cn('h-3.5 w-3.5', session.pinned && 'fill-warn text-warn')} />
                                </button>
                                <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 dark:text-zinc-400 dark:hover:bg-[#333]" title="Rename" aria-label="Rename chat" onClick={(e) => { e.stopPropagation(); setRenamingChatId(session.id); setRenameValue(session.title || ''); }}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-danger/70 hover:bg-gray-100 hover:text-danger dark:hover:bg-[#333]" title="Delete chat" aria-label="Delete chat" onClick={(e) => { e.stopPropagation(); deleteChat(session.id); }}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              ) : null}

              <div ref={chatMessagesRef} className="chat-scrollbar chat-messages flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden px-4 py-4" aria-live="polite">
                {chatMessages.length === 0 ? (
                  <div className="chat-welcome">
                    <p className="m-0 max-w-[92%] whitespace-pre-wrap break-words rounded-2xl rounded-tl-md bg-gray-100 px-3 py-2 text-[14px] leading-6 text-gray-800 dark:bg-[#2A2A2A] dark:text-zinc-100">
                      Describe a system to design. I'll map its components and connections onto the canvas.
                    </p>
                  </div>
                ) : (
                  chatMessages.map((message) => {
                    const isUser = message.role === 'user';
                    if (isUser) {
                      return (
                        <div key={message.id} className="flex justify-end">
                          <div className="chat-message chat-message-user max-w-[92%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-md bg-blue-50 px-3 py-2 text-[14px] leading-6 text-gray-900 dark:bg-blue-900/30 dark:text-white">
                            {message.text}
                          </div>
                        </div>
                      );
                    }
                    const isError = message.status === 'failed';
                    return (
                      <div key={message.id} className="flex justify-start">
                        <div className={cn('chat-message chat-message-assistant min-w-0 max-w-[92%] whitespace-pre-wrap break-words rounded-2xl rounded-tl-md px-3 py-2 text-[14px] leading-6', isError ? 'bg-transparent p-0 text-gray-800 dark:text-zinc-100' : 'bg-gray-100 text-gray-800 dark:bg-[#2A2A2A] dark:text-zinc-100')}>
                          {!isError ? message.text : null}
                          {message.status === 'working' && message.activity === 'design' ? <RunStatus run={pending} error={null} /> : null}
                          {message.status === 'working' && message.activity === 'chat' ? (
                            <span className="chat-thinking mt-2 inline-flex items-center gap-2 text-[11px] text-gray-500 dark:text-zinc-400">
                              <i className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
                              {planStep !== 'idle' && planStep !== 'done' ? PLAN_LABELS[planStep] : 'Thinking'}
                            </span>
                          ) : null}
                          {isError ? (
                            runError ? <RunStatus run={null} error={runError} /> : (
                              <ChatErrorCard
                                raw={message.text || 'Something went wrong.'}
                                onRetry={() => {
                                  const last = [...chatMessagesStateRef.current].reverse().find((m) => m.role === 'user')?.text;
                                  if (last) sendChatMessageRef.current(last);
                                }}
                              />
                            )
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {pendingProposal ? (
                <div className="patch-proposal mx-3 mb-2 rounded-lg border border-gray-200 bg-white p-3.5 text-[12px] text-gray-900 shadow-sm dark:border-white/10 dark:bg-[#252525] dark:text-white" role="region" aria-label="Proposed diagram edit">
                  <div className="patch-proposal-head mb-2 flex items-center justify-between gap-2">
                    <strong className="font-semibold text-gray-900 dark:text-white">Proposed edit</strong>
                    <span className="text-[11px] text-gray-500 dark:text-zinc-400">Review before applying</span>
                  </div>
                  <ul className="chat-scrollbar patch-proposal-list mb-2 max-h-36 overflow-auto pl-4 text-[12px] leading-relaxed text-gray-700 dark:text-zinc-200">
                    {pendingProposal.summary.map((s, i) => <li key={i}>{s}</li>)}
                  </ul>
                  <div className="patch-proposal-actions flex gap-2">
                    <Button type="button" variant="default" size="xs" onClick={acceptProposal} className="rounded-md bg-gray-900 px-3 py-1.5 text-[12px] font-semibold text-white shadow-sm hover:bg-gray-800 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100">Accept</Button>
                    <Button type="button" variant="ghost" size="xs" onClick={rejectProposal} className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-gray-700 hover:bg-gray-50 dark:border-white/10 dark:bg-[#252525] dark:text-zinc-200 dark:hover:bg-[#333]">Reject</Button>
                  </div>
                </div>
              ) : null}
              {planStep !== 'idle' && planStep !== 'done' && !pendingProposal ? (
                <div className="plan-status mx-3 mb-2 rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] px-3 py-1.5 text-[11px] text-gray-500 dark:text-zinc-400" aria-live="polite">
                  {PLAN_LABELS[planStep]}
                </div>
              ) : null}
              {entry.draft.components.length > 0 && chatInput.trim() === '' ? (
                <div className="mx-3 mb-1 flex gap-1.5 overflow-x-auto whitespace-nowrap" aria-label="Suggestions">
                  {['Fix bottlenecks', 'Add caching', 'Explain design'].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className="inline-flex h-7 shrink-0 items-center rounded-full border border-gray-200 bg-white px-2.5 text-[11px] font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:border-white/10 dark:bg-[#252525] dark:text-zinc-300 dark:hover:bg-[#333] dark:hover:text-white"
                      onClick={() => setChatInput(chip)}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="shrink-0 border-t border-gray-200 bg-white dark:border-white/10 dark:bg-[#1E1E1E]">
                <PromptBox disabled={locked || chatBusy} value={chatInput} onChange={setChatInput} onSubmit={sendChatMessage} />
              </div>
            </section>
          )}
          <div className="sr-only" aria-hidden="true">
            <select
              data-testid="fixture-select"
              value={entry.name}
              disabled={locked}
              onChange={(e) => selectFixture(e.target.value as FixtureName)}
            >
              {FIXTURE_NAMES.map((name) => (
                <option key={name} value={name}>{FIXTURES[name].label}</option>
              ))}
              <option value="live" disabled>Live run</option>
            </select>
            <button type="button" data-testid="fit-button" disabled={locked} onClick={() => setOverviewNonce((v) => v + 1)}>Fit canvas</button>
            <div data-testid="issues-panel">{entry.name === 'live' ? `live run · ${entry.label}` : entry.label}</div>
          </div>
          {locked ? <span data-testid="lock-indicator" className="sr-only">Locked while the agent runs</span> : null}
        </aside>

        {!sidebarCollapsed ? (
          <div
            className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors duration-100 hover:bg-blue-400/40"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chat and canvas"
            onPointerDown={startSidebarResize}
            onPointerMove={onSidebarResize}
            onPointerUp={endSidebarResize}
            onPointerCancel={endSidebarResize}
          />
        ) : null}

        <main className="canvas-column relative m-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#141414]" data-theme={theme}>
          <nav aria-label="Architecture dashboard" data-testid="dashboard-tabs" className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-gray-200 bg-white px-3 dark:border-white/10 dark:bg-[#1E1E1E]">
            {DASHBOARD_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = dashboardTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`dashboard-tab-${tab.id}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => selectDashboardTab(tab.id)}
                  className={cn(
                    'flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[12px] font-semibold transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-gray-400/50',
                    active
                      ? 'border-gray-900 text-gray-900 dark:border-white dark:text-white'
                      : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-zinc-400 dark:hover:text-white',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {tab.label}
                </button>
              );
            })}
            <div className="ml-auto flex shrink-0 items-center gap-3 pl-3">
              <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-gray-500 dark:text-zinc-400">
                <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                Local workspace
              </span>
              <button
                type="button"
                data-testid="run-simulation"
                onClick={() => void handleRunSimulation()}
                disabled={simulationBusy || locked}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-fg transition-colors duration-100 hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40"
              >
                <Activity className="h-3 w-3" aria-hidden="true" />
                Run simulation
              </button>
            </div>
          </nav>
          {analysisError !== null ? (
            <div role="alert" data-testid="analysis-error" className="flex shrink-0 items-center gap-2 border-b border-danger/20 border-l-2 border-l-danger/70 bg-danger/[0.06] px-5 py-1.5 text-[11px] text-danger">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger" aria-hidden="true" />
              <span className="truncate">{analysisError}</span>
            </div>
          ) : null}
          {dashboardTab === 'canvas' ? (
          <>
          <div className="canvas-stage relative min-h-0 flex-1">
            {layoutError !== null ? (
              <div className="canvas-toast absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[11px] text-danger" role="alert">
                {layoutError}
              </div>
            ) : null}
            <ErrorBoundary>
              <Canvas
                key="workbench"
                result={committed.layout}
                issues={entry.issues.issues}
                theme={theme}
                locked={locked}
                focus={initial.focus}
                zoom={initial.zoom}
                fitNonce={fitNonce}
                overviewNonce={overviewNonce}
                fixtureName="canvas"
                positions={positions}
                selection={selection}
                bottleneckIds={simulation?.bottlenecks.map((b) => b.component_id) ?? []}
                killedNodeIds={simulation?.chaos_killed_node_ids ?? []}
                failedNodeIds={failedNodeIds}
                simulationRan={simulation !== null}
                onSelect={(kind, id) => setSelection({ kind, id })}
                onClearSelection={() => setSelection(null)}
                onPositionChange={updatePosition}
                onConnect={connectComponents}
                onReconnect={reconnectEdge}
                onDelete={deleteSelection}
                onDeleteMany={deleteMany}
                onDuplicate={duplicateSelected}
                onAlign={alignSelected}
                onGraphSnapshot={captureCanvasGraph}
                clearNonce={canvasClearNonce}
                onReady={() => {}}
              />
            </ErrorBoundary>
          </div>
          </>
          ) : dashboardTab === 'simulation' ? (
          <section data-testid="dashboard-panel-simulation" aria-label="Simulation results" className="chat-scrollbar min-h-0 flex-1 overflow-auto p-5">
            <div className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-4">
                <PanelCard label="Stress test parameters" meta="LOAD PROFILE" bodyClassName="flex flex-col gap-4 p-4">
                  <label htmlFor="simulation-peak-rps" className="block">
                    <span className="mb-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-[11px] font-medium text-gray-700 dark:text-zinc-200">Peak RPS</span>
                      <span className="text-[11px] text-gray-400 dark:text-zinc-500">req/s</span>
                    </span>
                    <Input
                      id="simulation-peak-rps"
                      data-testid="peak-rps-input"
                      type="number"
                      min={1}
                      max={10000000}
                      value={peakRps}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        setPeakRps(Number.isFinite(value) ? Math.min(10000000, Math.max(1, value)) : 1);
                      }}
                      className="h-8 w-full border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] tabular-nums text-[12px]"
                    />
                    <span className="mt-1.5 block text-[11px] leading-relaxed text-gray-400 dark:text-zinc-500">Target sustained request rate for the test.</span>
                  </label>
                  <label htmlFor="simulation-duration-s" className="block">
                    <span className="mb-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-[11px] font-medium text-gray-700 dark:text-zinc-200">Duration</span>
                      <span className="text-[11px] text-gray-400 dark:text-zinc-500">seconds</span>
                    </span>
                    <Input
                      id="simulation-duration-s"
                      data-testid="duration-s-input"
                      type="number"
                      min={1}
                      max={86400}
                      value={durationS}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        setDurationS(Number.isFinite(value) ? Math.min(86400, Math.max(1, Math.round(value))) : 1);
                      }}
                      className="h-8 w-full border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] tabular-nums text-[12px]"
                    />
                    <span className="mt-1.5 block text-[11px] leading-relaxed text-gray-400 dark:text-zinc-500">How long the peak load is applied.</span>
                  </label>
                </PanelCard>
                <div className="rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-4">
                  <div className="flex items-center gap-2">
                    <span className={cn('h-2 w-2 rounded-full', simulation === null ? 'bg-gray-100 dark:bg-[#333333]' : simulation.ok ? 'bg-ok' : 'bg-danger')} aria-hidden="true" />
                    <span className={cn('text-[12px] font-medium', METRIC_TONES[simulation === null ? 'neutral' : simulation.ok ? 'good' : 'bad'])}>
                      {simulation === null ? 'Idle' : simulation.ok ? 'Passed' : 'Failed'}
                    </span>
                  </div>
                  {simulation === null ? (
                    <p className="m-0 mt-3 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">No simulation has been run for this design.</p>
                  ) : (
                    <p data-testid="simulation-summary" className="m-0 mt-3 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">
                      {simulation.ok
                        ? `${formatMetric(simulation.peak_rps)} RPS sustained for ${formatMetric(simulation.duration_s)}s · no bottlenecks found.`
                        : `${formatMetric(simulation.bottlenecks.length)} bottlenecks found at ${formatMetric(simulation.peak_rps)} RPS · ${formatMetric(simulation.total_dropped_rps)} RPS dropped.`}
                    </p>
                  )}
                  <div className="mt-4 rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400">Health score</span>
                      <span data-testid="health-score" className={cn('text-[26px] font-medium tabular-nums tracking-tight', METRIC_TONES[healthTone])}>
                        {healthScore}%
                      </span>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-[#333333]" aria-hidden="true">
                      <div
                        className={cn('h-full rounded-full', healthTone === 'bad' ? 'bg-danger' : healthTone === 'warn' ? 'bg-warn' : 'bg-ok')}
                        style={{ width: `${healthScore}%` }}
                      />
                    </div>
                    <p className="m-0 mt-2 text-[11px] tabular-nums text-gray-400 dark:text-zinc-500">
                      {simulation?.validation
                        ? `${simulation.validation.critical_passed}/${simulation.validation.critical_total} critical · ${simulation.validation.warning_failed} warning(s)`
                        : 'Validation data unavailable'}
                    </p>
                  </div>
                  {simulation !== null && !simulation.ok ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      data-testid="fix-bottlenecks"
                      disabled={refactorBusy || chatBusy || simulationBusy || locked || !hasFixableIssues}
                      aria-busy={refactorBusy}
                      onClick={() => void runRefactorAgent()}
                      className="mt-4 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-[12px] font-semibold text-gray-900 shadow-sm hover:bg-gray-50 dark:border-white/10 dark:bg-[#252525] dark:text-white dark:hover:bg-[#333]"
                    >
                      {refactorBusy ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-500" aria-hidden="true" />
                      ) : (
                        <Zap className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                      )}
                      {refactorBusy ? 'Waiting for Judge…' : 'Fix bottlenecks'}
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  <MetricTile label="Peak RPS" value={simulation === null ? '—' : formatMetric(simulation.peak_rps)} />
                  <MetricTile label="Dropped RPS" value={simulation === null ? '—' : formatMetric(simulation.total_dropped_rps)} tone={simulation !== null && simulation.total_dropped_rps > 0 ? 'bad' : 'neutral'} />
                  <MetricTile label="Bottlenecks" value={simulation === null ? '—' : String(simulation.bottlenecks.length)} tone={simulation !== null && simulation.bottlenecks.length > 0 ? 'bad' : simulation !== null ? 'good' : 'neutral'} />
                  <MetricTile label="Estimated cost" value={simulation === null ? '—' : `$${simulation.estimated_cost_usd.toFixed(2)}`} />
                </div>

                <PanelCard label="Bottlenecks" meta={simulation === null ? undefined : `${simulation.bottlenecks.length} found`} bodyClassName="p-3">
                  {simulation === null ? (
                    <EmptyState title="Awaiting simulation" detail="Run a stress test to surface capacity limits." />
                  ) : simulation.bottlenecks.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg border border-ok/20 bg-ok/[0.05] px-3 py-2.5 text-[11px] text-ok">
                      <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
                      No bottlenecks detected
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {simulation.bottlenecks.map((bottleneck) => (
                        <li key={bottleneck.component_id} className="rounded-lg border border-gray-200 dark:border-white/10 border-l-2 border-l-danger/70 bg-danger/[0.04] px-3 py-2.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-[12px] font-medium text-gray-900 dark:text-white">{bottleneck.component_name}</span>
                            <span className="text-[11px] tabular-nums text-danger">
                              {utilizationPercent(bottleneck.utilization)}% util · {formatMetric(bottleneck.dropped_rps)} RPS dropped
                            </span>
                          </div>
                          <p className="m-0 mt-1 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">{bottleneck.recommendation}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </PanelCard>

                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  {VALIDATION_GROUPS.map((group) => (
                    <ValidationGroupPanel
                      key={group.id}
                      group={group}
                      checks={validationChecks}
                      hasSimulation={simulation !== null}
                    />
                  ))}
                </div>

                <PanelCard label="Node loads" meta={simulation === null ? undefined : `${simulation.node_loads.length} nodes`} bodyClassName="p-0">
                  <div className="chat-scrollbar overflow-x-auto">
                    <table className="w-full min-w-[820px] border-collapse text-left">
                      <thead className="bg-gray-50 dark:bg-[#252525]">
                        <tr>
                          {['Component', 'Load (RPS)', 'Utilization', 'Latency (ms)', 'Replicas', 'Cost/hr'].map((column) => (
                            <th key={column} className="border-b border-gray-200 dark:border-white/10 px-4 py-2 text-[11px] font-medium text-gray-500 dark:text-zinc-400">{column}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {simulation?.node_loads.map((load) => {
                          const computeMs = load.compute_latency_ms ?? 0;
                          const queueMs = load.queue_latency_ms ?? 0;
                          const networkMs = load.network_latency_ms ?? 0;
                          return (
                          <tr key={load.component_id} className="transition-colors hover:bg-gray-100 dark:hover:bg-[#333333]">
                            <td className="px-4 py-2.5">
                              <span className="block text-[11px] text-gray-900 dark:text-white">{load.name}</span>
                              <span className="mt-0.5 block font-mono text-[11px] text-gray-400 dark:text-zinc-500">{load.component_id}</span>
                            </td>
                            <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-700 dark:text-zinc-200">
                              {formatMetric(load.load_rps)} <span className="text-gray-400 dark:text-zinc-500">/ {formatMetric(load.capacity_rps)}</span>
                            </td>
                            <td className="px-4 py-2.5">
                              <span className={cn('text-[11px] tabular-nums', METRIC_TONES[utilizationTone(load.utilization)])}>{utilizationPercent(load.utilization)}%</span>
                              <UtilizationBar utilization={load.utilization} />
                            </td>
                            <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-700 dark:text-zinc-200">
                              <span className="block">{formatMetric(load.latency_ms, 1)}ms</span>
                              <span className="mt-0.5 block text-[11px] text-gray-400 dark:text-zinc-500">Compute: {formatMetric(computeMs, 1)}ms, Queue: {formatMetric(queueMs, 1)}ms, Network: {formatMetric(networkMs, 1)}ms</span>
                            </td>
                            <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">{formatMetric(load.replicas)}</td>
                            <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">${(typeof load.hourly_cost_usd === 'number' ? load.hourly_cost_usd : 0).toFixed(2)}</td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {simulation !== null && simulation.node_loads.length === 0 ? (
                      <div className="px-4 py-8 text-center text-[11px] text-gray-400 dark:text-zinc-500">No node load data.</div>
                    ) : null}
                  </div>
                </PanelCard>

                <div className="overflow-hidden rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E]">
                  <div className="flex items-center gap-2 border-b border-gray-200 dark:border-white/10 px-3 py-2">
                    <Terminal className="h-3.5 w-3.5 text-gray-500 dark:text-zinc-400" aria-hidden="true" />
                    <span className="text-[11px] text-gray-500 dark:text-zinc-400">Event stream</span>
                    <span className="ml-auto text-[11px] tabular-nums text-gray-400 dark:text-zinc-500">{simulation?.events.length ?? 0} events</span>
                  </div>
                  <ol className="chat-scrollbar max-h-56 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
                    {simulation === null || simulation.events.length === 0 ? (
                      <li className="text-gray-400 dark:text-zinc-500">No events recorded.</li>
                    ) : simulation.events.map((event, index) => {
                      const label = event.severity === 'warning' ? 'warn' : event.severity;
                      const tone = event.severity === 'info' ? 'text-accent' : event.severity === 'warning' ? 'text-warn' : 'text-danger';
                      return (
                        <li key={`${event.t_s}-${index}`} className="flex gap-2 whitespace-pre-wrap">
                          <span className="shrink-0 text-gray-400 dark:text-zinc-500">{event.t_s}s</span>
                          <span className={cn('shrink-0', tone)}>[{label}]</span>
                          <span className="min-w-0 text-gray-500 dark:text-zinc-400">{event.message}</span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              </div>
            </div>
          </section>
          ) : dashboardTab === 'chaos' ? (
          <section data-testid="dashboard-panel-chaos" aria-label="Chaos engineering" className="chat-scrollbar min-h-0 flex-1 overflow-auto p-5">
            <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[15px] font-medium tracking-tight text-gray-900 dark:text-white">Chaos engineering</h2>
                  <p className="mt-1 m-0 text-[11px] text-gray-400 dark:text-zinc-500">Inject failures and observe cascading degradation</p>
                </div>
                <Button type="button" size="xs" variant="secondary" data-testid="run-chaos-simulation" onClick={() => void handleRunSimulation()} disabled={simulationBusy || locked} className="border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] font-medium text-gray-900 dark:text-white hover:bg-gray-200 dark:hover:bg-[#3A3A3A]">
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  Run simulation
                </Button>
              </div>

              <PanelCard label="Failure injections" meta={`${entry.draft.components.length} nodes`} bodyClassName="p-0">
                <div className="chat-scrollbar overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left">
                    <thead className="bg-gray-50 dark:bg-[#252525]">
                      <tr>
                        {['Component', 'Type', 'Kill', 'Latency (ms)'].map((column) => (
                          <th key={column} className="border-b border-gray-200 dark:border-white/10 px-4 py-2 text-[11px] font-medium text-gray-500 dark:text-zinc-400">{column}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {entry.draft.components.map((component) => {
                        const killed = chaosKills[component.id] === true;
                        const latency = chaosLatencyMs[component.id] ?? 0;
                        return (
                          <tr key={component.id} data-testid={`chaos-node-${component.id}`} className={cn('transition-colors hover:bg-gray-100 dark:hover:bg-[#333333]', killed && 'bg-danger/[0.04]')}>
                            <td className="px-4 py-2.5">
                              <span className="block text-[11px] text-gray-900 dark:text-white">{component.name}</span>
                              <span className="mt-0.5 block font-mono text-[11px] text-gray-400 dark:text-zinc-500">{component.id}</span>
                            </td>
                            <td className="px-4 py-2.5 text-[11px] text-gray-500 dark:text-zinc-400">{component.type}</td>
                            <td className="px-4 py-2.5">
                              <button
                                type="button"
                                data-testid={`chaos-kill-${component.id}`}
                                aria-pressed={killed}
                                onClick={() => setChaosKills((prev) => ({ ...prev, [component.id]: !prev[component.id] }))}
                                className={cn(
                                  'rounded-md border px-2.5 py-1 text-[11px] transition-colors',
                                  killed ? 'border-danger/40 bg-danger/20 text-danger' : 'border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] text-gray-500 dark:text-zinc-400 hover:bg-gray-200 dark:hover:bg-[#3A3A3A]',
                                )}
                              >
                                {killed ? 'Killed' : 'Kill'}
                              </button>
                            </td>
                            <td className="px-4 py-2.5">
                              <Input
                                data-testid={`chaos-latency-${component.id}`}
                                type="number"
                                min={0}
                                max={60000}
                                value={latency}
                                onChange={(event) => {
                                  const value = Number(event.target.value);
                                  setChaosLatencyMs((prev) => ({ ...prev, [component.id]: Number.isFinite(value) ? Math.max(0, value) : 0 }));
                                }}
                                className="h-8 w-28 border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] tabular-nums text-[12px]"
                                aria-label={`Latency injection for ${component.name}`}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </PanelCard>

              {simulation?.chaos_killed_node_ids && simulation.chaos_killed_node_ids.length > 0 ? (
                <PanelCard label="Chaos impact" meta={`${simulation.chaos_killed_node_ids.length} killed`} bodyClassName="p-3">
                  <p className="m-0 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">
                    Killed nodes: <span className="font-mono text-danger">{simulation.chaos_killed_node_ids.join(', ')}</span>. Observe cascading failures in Simulation and on the Canvas.
                  </p>
                </PanelCard>
              ) : null}
            </div>
          </section>
          ) : dashboardTab === 'cost' ? (
          <section data-testid="dashboard-panel-cost" aria-label="Cost analysis" className="chat-scrollbar min-h-0 flex-1 overflow-auto p-5">
            <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[15px] font-medium tracking-tight text-gray-900 dark:text-white">Cost analysis</h2>
                  <p className="mt-1 m-0 text-[11px] text-gray-400 dark:text-zinc-500">Monthly model · {costAnalysis?.currency ?? '—'}</p>
                </div>
                <Button type="button" size="xs" variant="secondary" data-testid="run-cost" onClick={() => void handleRunCost()} disabled={costBusy || locked} className="border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] font-medium text-gray-900 dark:text-white hover:bg-gray-200 dark:hover:bg-[#3A3A3A]">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Run cost analysis
                </Button>
              </div>
              {costBusy ? (
                <div data-testid="cost-status" role="status" className="flex items-center gap-2 px-4 py-2 text-[11px] text-gray-500 dark:text-zinc-400">
                  <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                  <span>{costStatus ?? 'Fetching live AWS prices...'}</span>
                </div>
              ) : null}
              {costAnalysis === null ? (
                <EmptyState title="Awaiting cost analysis" detail="No cost analysis has been run for this design." />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    <MetricTile label="Compute cost" value={`${costAnalysis.currency} ${formatMetric(costAnalysis.compute_monthly_usd ?? 0, 2)}`} />
                    <MetricTile label="Storage cost" value={`${costAnalysis.currency} ${formatMetric(costAnalysis.storage_monthly_usd ?? 0, 2)}`} />
                    <MetricTile label="Data transfer cost" value={`${costAnalysis.currency} ${formatMetric(costAnalysis.data_transfer_monthly_usd ?? 0, 2)}`} />
                    <MetricTile label="Total monthly bill" value={`${costAnalysis.currency} ${formatMetric(costAnalysis.total_monthly_bill_usd ?? costAnalysis.monthly_total_usd, 2)}`} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p data-testid="cost-summary" className="m-0 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">
                      Currency: {costAnalysis.currency} · Monthly hours: {costAnalysis.monthly_hours} ·
                      Hourly: {costAnalysis.hourly_total_usd} · Monthly: {costAnalysis.monthly_total_usd}
                    </p>
                    <span
                      data-testid="cost-pricing-indicator"
                      className={cn(
                        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px]',
                        costAnalysis.pricing_source === 'live'
                          ? 'border-ok/30 bg-ok/10 text-ok'
                          : 'border-gray-300 dark:border-white/20 bg-gray-100 dark:bg-[#333333] text-gray-500 dark:text-zinc-400',
                      )}
                    >
                      {costAnalysis.pricing_source === 'live'
                        ? `Live Pricing (Updated: ${costAnalysis.pricing_updated_at === new Date().toISOString().slice(0, 10) ? 'Today' : (costAnalysis.pricing_updated_at ?? 'Today')})`
                        : 'Cached Pricing (Offline)'}
                    </span>
                  </div>
                  {costAnalysis.items.length > 0 ? (
                    <PanelCard label="Monthly distribution" meta={`${costAnalysis.items.length} components`} bodyClassName="p-4">
                      <div className="flex h-2 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-[#333333]">
                        {topCostItems(costAnalysis.items).map((item, index) => {
                          const share = costAnalysis.monthly_total_usd > 0 ? (item.monthly_cost_usd / costAnalysis.monthly_total_usd) * 100 : 0;
                          return (
                            <div
                              key={item.component_id}
                              className={cn('h-full', index % 2 === 0 ? 'bg-gray-700 dark:bg-zinc-300' : 'bg-gray-300 dark:bg-zinc-600')}
                              style={{ width: `${Math.max(0, Math.min(100, share))}%` }}
                              title={`${item.name}: ${formatMetric(share, 1)}%`}
                            />
                          );
                        })}
                      </div>
                      <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
                        {topCostItems(costAnalysis.items).map((item) => (
                          <div key={item.component_id} className="flex items-baseline justify-between gap-3 text-[11px]">
                            <span className="truncate text-gray-500 dark:text-zinc-400">{item.name}</span>
                            <span className="shrink-0 tabular-nums text-gray-700 dark:text-zinc-200">
                              {costAnalysis.monthly_total_usd > 0 ? formatMetric((item.monthly_cost_usd / costAnalysis.monthly_total_usd) * 100, 1) : '0.0'}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </PanelCard>
                  ) : null}
                  <PanelCard label="Cost breakdown" meta={`${costAnalysis.items.length} line items`} bodyClassName="p-0">
                    <div className="chat-scrollbar overflow-x-auto">
                      <table className="w-full min-w-[720px] border-collapse text-left">
                        <thead className="bg-gray-50 dark:bg-[#252525]">
                          <tr>
                            {['Component', 'Type', 'Replicas', 'Unit', 'Hourly', 'Monthly', 'Basis'].map((column) => (
                              <th key={column} className="border-b border-gray-200 dark:border-white/10 px-4 py-2 text-[11px] font-medium text-gray-500 dark:text-zinc-400">{column}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {costAnalysis.items.map((item) => (
                            <tr key={item.component_id} className="transition-colors hover:bg-gray-100 dark:hover:bg-[#333333]">
                              <td className="px-4 py-2.5">
                                <span className="block text-[11px] text-gray-900 dark:text-white">{item.name}</span>
                                <span className="mt-0.5 block font-mono text-[11px] text-gray-400 dark:text-zinc-500">{item.component_id}</span>
                              </td>
                              <td className="px-4 py-2.5 text-[11px] text-gray-500 dark:text-zinc-400">{item.type}</td>
                              <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">{item.replicas}</td>
                              <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">{item.unit_cost_usd}</td>
                              <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-500 dark:text-zinc-400">{item.hourly_cost_usd}</td>
                              <td className="px-4 py-2.5 text-[11px] tabular-nums text-gray-900 dark:text-white">{item.monthly_cost_usd}</td>
                              <td className="px-4 py-2.5 text-[11px] text-gray-500 dark:text-zinc-400">{item.basis}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {costAnalysis.items.length === 0 ? (
                        <div className="px-4 py-8 text-center text-[11px] text-gray-400 dark:text-zinc-500">No cost items.</div>
                      ) : null}
                    </div>
                  </PanelCard>
                </>
              )}
            </div>
          </section>
          ) : (
          <section data-testid="dashboard-panel-security" aria-label="Security analysis" className="chat-scrollbar min-h-0 flex-1 overflow-auto p-5">
            <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[15px] font-medium tracking-tight text-gray-900 dark:text-white">Security analysis</h2>
                  <p className="mt-1 m-0 text-[11px] text-gray-400 dark:text-zinc-500">Static review · design draft</p>
                </div>
                <Button type="button" size="xs" variant="secondary" data-testid="run-security" onClick={() => void handleRunSecurity()} disabled={securityBusy || locked} className="border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] font-medium text-gray-900 dark:text-white hover:bg-gray-200 dark:hover:bg-[#3A3A3A]">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Run security analysis
                </Button>
              </div>
              {securityBusy ? (
                <div data-testid="security-status" role="status" className="flex items-center gap-2 px-4 py-2 text-[11px] text-gray-500 dark:text-zinc-400">
                  <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                  <span>{securityStatus ?? 'Scanning graph for vulnerabilities...'}</span>
                </div>
              ) : null}
              {securityAnalysis === null ? (
                <EmptyState title="Awaiting security analysis" detail="No security analysis has been run for this design." />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    <MetricTile label="Result" value={securityAnalysis.passed ? 'Passed' : 'Review'} tone={securityAnalysis.passed ? 'good' : 'bad'} />
                    <MetricTile label="Findings" value={formatMetric(securityAnalysis.findings.length)} tone={securityAnalysis.findings.length === 0 ? 'good' : 'neutral'} />
                    <MetricTile label="Critical" value={formatMetric(securityAnalysis.findings.filter((finding) => finding.severity === 'critical').length)} tone={securityAnalysis.findings.some((finding) => finding.severity === 'critical') ? 'bad' : 'neutral'} />
                    <MetricTile label="Warnings" value={formatMetric(securityAnalysis.findings.filter((finding) => finding.severity === 'warning').length)} tone={securityAnalysis.findings.some((finding) => finding.severity === 'warning') ? 'warn' : 'neutral'} />
                  </div>
                  <p data-testid="security-summary" className="m-0 font-mono text-[11px] text-gray-500 dark:text-zinc-400">
                    Result: {securityAnalysis.passed ? 'passed' : 'findings to review'}
                  </p>
                  {securityAnalysis.findings.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg border border-ok/20 bg-ok/[0.05] px-3 py-2.5 text-[11px] text-ok">
                      <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
                      No findings.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-5">
                      {([
                        { id: 'network', label: 'Network risks' },
                        { id: 'access_control', label: 'Access Control Risks' },
                      ] as const).map((group) => {
                        const findings = [...securityAnalysis.findings]
                          .filter((f) => (f.category ?? 'network') === group.id)
                          .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
                        return (
                          <section key={group.id} aria-label={group.label} className="flex flex-col gap-3">
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="m-0 text-[11px] font-medium text-gray-500 dark:text-zinc-400">{group.label}</h3>
                              <span className="font-mono text-[11px] text-gray-400 dark:text-zinc-500">{formatMetric(findings.length)} finding{findings.length === 1 ? '' : 's'}</span>
                            </div>
                            {findings.length === 0 ? (
                              <div className="rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] px-3 py-2.5 text-[11px] text-gray-500 dark:text-zinc-400">No findings in this category.</div>
                            ) : (
                              <ul className="flex flex-col gap-3">
                                {findings.map((finding, index) => (
                                  <li key={`${finding.rule}-${finding.component_id ?? finding.connection_id ?? index}`} className="rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-4">
                                    <p className="m-0 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">
                                      <SeverityChip severity={finding.severity} />{' '}
                                      <span className="font-medium text-gray-900 dark:text-white">{finding.title}</span>{' '}
                                      <span className="font-mono text-gray-400 dark:text-zinc-500">({finding.rule}):</span>{' '}
                                      {finding.message} {finding.recommendation}
                                    </p>
                                    {finding.component_id !== null || finding.connection_id !== null ? (
                                      <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono text-[11px] text-gray-400 dark:text-zinc-500">
                                        {finding.component_id !== null ? <span className="rounded border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] px-1.5 py-0.5">{finding.component_id}</span> : null}
                                        {finding.connection_id !== null ? <span className="rounded border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] px-1.5 py-0.5">{finding.connection_id}</span> : null}
                                      </div>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </section>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
          )}
          <SidePanel
            entry={entry}
            selection={selection}
            simulation={simulation}
            onChangeComponent={updateComponent}
            onChangeConnection={updateConnection}
            onChangeGroup={updateGroup}
            onClearSelection={() => setSelection(null)}
            onDelete={() => selection !== null && deleteSelection(selection)}
          />
        </main>

      {templatesOpen ? (
        <div className="modal-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-5" role="dialog" aria-modal="true" aria-label="Templates and remix" onClick={() => setTemplatesOpen(false)}>
          <div className="modal-panel max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E] p-5" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head mb-4 flex items-center justify-between gap-3">
              <h2 className="m-0 text-[15px] font-medium text-gray-900 dark:text-white">Templates &amp; Remix</h2>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setTemplatesOpen(false)} aria-label="Close templates"><X className="h-3.5 w-3.5" /></Button>
            </div>
            <p className="m-0 text-[12px] text-gray-500 dark:text-zinc-400">Start from a template or remix the current design.</p>
            <div className="modal-grid mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {DESIGN_TEMPLATES.map((t) => (
                <button key={t.id} type="button" className="modal-card rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-3.5 text-left transition-colors hover:border-accent/35 hover:bg-accent/[0.07]" onClick={() => applyTemplatePrompt(t.prompt)}>
                  <h3 className="m-0 text-[13px] font-medium text-gray-900 dark:text-white">{t.name}</h3>
                  <p className="mt-1 m-0 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">{t.description}</p>
                </button>
              ))}
            </div>
            <h3 className="mb-2 mt-5 text-[13px] font-medium text-gray-900 dark:text-white">Remix current design</h3>
            <div className="modal-grid grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {REMIX_ACTIONS.map((r) => (
                <button key={r.id} type="button" className="modal-card rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-3.5 text-left transition-colors hover:border-accent/35 hover:bg-accent/[0.07] disabled:opacity-40" onClick={() => applyTemplatePrompt(r.prompt)} disabled={entry.draft.components.length === 0}>
                  <h3 className="m-0 text-[13px] font-medium text-gray-900 dark:text-white">{r.label}</h3>
                  <p className="mt-1 m-0 text-[11px] leading-relaxed text-gray-500 dark:text-zinc-400">Apply as an AI-assisted design update.</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {importOpen ? (
        <div className="modal-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-5" role="dialog" aria-modal="true" aria-label="Import source" onClick={() => setImportOpen(false)}>
          <div className="modal-panel max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E] p-5" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head mb-4 flex items-center justify-between gap-3">
              <h2 className="m-0 text-[15px] font-medium text-gray-900 dark:text-white">Generate from source</h2>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setImportOpen(false)} aria-label="Close import"><X className="h-3.5 w-3.5" /></Button>
            </div>
            <p className="m-0 text-[12px] text-gray-500 dark:text-zinc-400">Paste README, OpenAPI, Terraform, docker-compose, or a repo tree. Paladin will generate an editable typed diagram.</p>
            <div className="mb-3 mt-4 flex gap-2">
              <select className="modal-select h-9 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E] px-3 text-xs text-gray-900 dark:text-white outline-none focus-visible:border-accent/50" value={importKind} onChange={(e) => setImportKind(e.target.value as any)}>
                <option value="readme">README</option>
                <option value="openapi">OpenAPI</option>
                <option value="terraform">Terraform</option>
                <option value="docker-compose">docker-compose</option>
                <option value="repo-tree">Repo tree</option>
                <option value="other">Other</option>
              </select>
            </div>
            <Textarea className="modal-textarea min-h-48 font-mono text-[12px]" value={importText} onChange={(e) => setImportText(e.target.value)} placeholder="Paste source here..." />
            <div className="modal-actions mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="default" onClick={runImportSource} disabled={!importText.trim()} className="gap-1.5"><Sparkles className="h-3.5 w-3.5" /> Generate diagram</Button>
              <Button type="button" variant="ghost" onClick={() => setImportOpen(false)}>Cancel</Button>
            </div>
          </div>
        </div>
      ) : null}

      {historyOpen ? (
        <div className="modal-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-5" role="dialog" aria-modal="true" aria-label="Version history" onClick={() => setHistoryOpen(false)}>
          <div className="modal-panel max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E] p-5" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head mb-4 flex items-center justify-between gap-3">
              <h2 className="m-0 flex items-center gap-2 text-[15px] font-medium text-gray-900 dark:text-white"><History className="h-4 w-4 text-accent" /> Version history / checkpoints</h2>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setHistoryOpen(false)} aria-label="Close history"><X className="h-3.5 w-3.5" /></Button>
            </div>
            <p className="m-0 text-[12px] text-gray-500 dark:text-zinc-400">Local checkpoints for the current design. Restore creates an undo point.</p>
            <div className="modal-actions mb-3 mt-4 flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={createCheckpoint}>Save checkpoint</Button>
            </div>
            <div className="modal-list flex flex-col gap-2">
              {checkpoints.length === 0 ? (
                <div className="text-[12px] text-gray-400 dark:text-zinc-500">No checkpoints yet.</div>
              ) : checkpoints.map((cp) => (
                <div key={cp.id} className="modal-list-item flex items-center justify-between gap-3 rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#252525] p-3">
                  <div className="min-w-0">
                    <strong className="block truncate text-[12px] font-medium text-gray-900 dark:text-white">{cp.name}</strong>
                    <small className="mt-0.5 block text-[11px] text-gray-400 dark:text-zinc-500">{new Date(cp.createdAt).toLocaleString()} · {cp.draft.components.length} components</small>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <Button type="button" variant="ghost" size="xs" onClick={() => restoreCheckpoint(cp.id)}>Restore</Button>
                    <Button type="button" variant="ghost" size="xs" className="text-danger/70 hover:text-danger" onClick={() => deleteCheckpoint(cp.id)}>Delete</Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
