/**
 * Wire types for the local generation API.
 *
 * These describe only the JSON exchanged with the backend. They carry no
 * credentials, no provider details and no model settings.
 */

import type { ArchitectureDraft } from '../types/architecture.generated';
import type { DisplayIssue } from '../types/issues';

export type RunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'timeout';

export type RunErrorCode =
  | 'no_model_selected'
  | 'rate_limited'
  | 'provider_timeout'
  | 'run_timeout'
  | 'schema_invalid'
  | 'truncated'
  | 'transport_error'
  | 'internal_error'
  | 'connection_lost';

export interface RunError {
  code: RunErrorCode;
  message: string;
}

export type RunIssue = DisplayIssue;

export interface RunResult {
  draft: ArchitectureDraft;
  issues: RunIssue[];
  rules_version: string;
}

export interface CreateRunRequest {
  prompt: string;
}

export interface UpdateRunRequest {
  request: string;
  current_architecture: ArchitectureDraft;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatResponse {
  reply: string;
}

/** Exact React Flow arrays captured from the live canvas. */
export interface CanvasGraphSnapshot {
  nodes: unknown[];
  edges: unknown[];
}

export interface AssistantRequest {
  message: string;
  messages: ChatTurn[];
  current_architecture?: ArchitectureDraft | null;
  canvas_graph?: CanvasGraphSnapshot | null;
  selected_id?: string | null;
  selected_kind?: 'component' | 'connection' | 'group' | null;
  simulation?: SimulationResult | null;
}

export interface PatchOperation {
  op:
    | 'set_title'
    | 'set_summary'
    | 'add_component'
    | 'update_component'
    | 'remove_component'
    | 'add_connection'
    | 'update_connection'
    | 'remove_connection'
    | 'add_group'
    | 'update_group'
    | 'remove_group'
    | 'update_node'
    | 'bulk';
  id?: string | null;
  name?: string | null;
  summary?: string | null;
  component?: Record<string, unknown> | null;
  connection?: Record<string, unknown> | null;
  group?: Record<string, unknown> | null;
  patch?: Record<string, unknown> | null;
  data?: Record<string, unknown> | null;
  operations?: PatchOperation[] | null;
}

export interface AssistantResponse {
  kind: 'chat' | 'small_edit' | 'major_redesign' | 'review';
  reply: string;
  operations: PatchOperation[];
  redesign_prompt?: string | null;
}

export interface ChaosEvent {
  type: 'kill_node' | 'network_latency' | 'region_outage';
  node_id?: string | null;
  region?: string | null;
  latency_ms?: number;
}

export interface SimulationRequest {
  current_architecture: ArchitectureDraft;
  peak_rps: number;
  duration_s: number;
  chaos_events?: ChaosEvent[];
}

export interface SimulationEvent {
  t_s: number;
  severity: 'info' | 'warning' | 'error';
  component_id: string | null;
  connection_id: string | null;
  message: string;
}

export interface NodeLoad {
  component_id: string;
  name: string;
  type: string;
  load_rps: number;
  capacity_rps: number;
  utilization: number;
  bottleneck: boolean;
  replicas: number;
  latency_ms: number;
  compute_latency_ms?: number;
  queue_latency_ms?: number;
  network_latency_ms?: number;
  hourly_cost_usd: number;
}

export interface Bottleneck {
  component_id: string;
  component_name: string;
  utilization: number;
  dropped_rps: number;
  recommendation: string;
}

export type ValidationSeverity = 'critical' | 'warning';
export type ValidationStatus = 'pass' | 'fail';

export interface ValidationCheck {
  id: string;
  tier: number;
  tier_name: string;
  rule: string;
  severity: ValidationSeverity;
  status: ValidationStatus;
  title: string;
  message: string;
  recommendation: string;
  component_ids: string[];
  connection_ids: string[];
}

export interface ValidationSummary {
  health_score: number;
  critical_total: number;
  critical_passed: number;
  critical_failed: number;
  warning_total: number;
  warning_failed: number;
  checks: ValidationCheck[];
}

export interface NodeTimeSeries {
  component_id: string;
  name: string;
  load_rps: number[];
  latency_ms: number[];
  queue_depth: number[];
  utilization?: number[];
  failed?: boolean[];
}

export interface SimulationTimeSeries {
  tick_seconds: number;
  ticks: number;
  nodes: NodeTimeSeries[];
}

export interface SimulationResult {
  ok: boolean;
  peak_rps: number;
  duration_s: number;
  total_dropped_rps: number;
  estimated_cost_usd: number;
  node_loads: NodeLoad[];
  events: SimulationEvent[];
  bottlenecks: Bottleneck[];
  validation?: ValidationSummary;
  time_series?: SimulationTimeSeries;
  chaos_killed_node_ids?: string[];
}

export interface CostRequest {
  current_architecture: ArchitectureDraft;
  peak_rps?: number;
  duration_s?: number;
  average_payload_size_kb?: number;
}

export interface CostItem {
  component_id: string;
  name: string;
  type: string;
  replicas: number;
  unit_cost_usd: number;
  hourly_cost_usd: number;
  monthly_cost_usd: number;
  basis: string;
}

export interface CostResult {
  currency: string;
  monthly_hours: number;
  hourly_total_usd: number;
  monthly_total_usd: number;
  compute_monthly_usd?: number;
  storage_monthly_usd?: number;
  data_transfer_monthly_usd?: number;
  total_monthly_bill_usd?: number;
  pricing_source?: "live" | "cached" | "offline" | "test";
  pricing_updated_at?: string | null;
  items: CostItem[];
}

export interface SecurityRequest {
  current_architecture: ArchitectureDraft;
}

export interface SecurityFinding {
  rule: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  message: string;
  recommendation: string;
  category?: 'network' | 'access_control';
  component_id: string | null;
  connection_id: string | null;
}

export interface SecurityResult {
  passed: boolean;
  findings: SecurityFinding[];
}

export interface AnalyzeAllRequest {
  current_architecture: ArchitectureDraft;
  peak_rps: number;
  duration_s: number;
  average_payload_size_kb?: number;
  chaos_events?: ChaosEvent[];
}

export interface AnalyzeAllResult {
  simulation: SimulationResult;
  cost: CostResult;
  security: SecurityResult;
}

export interface TradeOffSummary {
  performance_improved: boolean;
  cost_delta_usd: number;
  security_new_issues: number;
  description: string;
}

export interface ConstitutionalViolation {
  rule: string;
  severity: 'critical';
  message: string;
}

export interface ArbitrationRequest {
  current_architecture: ArchitectureDraft;
  proposed_patch: PatchOperation[];
  peak_rps?: number;
  duration_s?: number;
  average_payload_size_kb?: number;
  chaos_events?: ChaosEvent[];
}

export interface ArbitrationResult {
  accepted: boolean;
  error: string | null;
  violations: ConstitutionalViolation[];
  trade_off_summary: TradeOffSummary | null;
  before: AnalyzeAllResult | null;
  after: AnalyzeAllResult | null;
}

export interface SecurityJobAccepted {
  job_id: string;
  state: string;
  started_at: string;
  max_wait_seconds: number;
}

export interface SecurityJobStatus {
  job_id: string;
  state: string;
  elapsed_ms: number;
  max_wait_seconds: number;
  result: SecurityResult | null;
  error: { code: string; message: string } | null;
}

export interface CreateRunResponse {
  run_id: string;
  state: RunState;
  started_at: string;
  max_run_seconds: number;
}

export interface GetRunResponse {
  run_id: string;
  state: RunState;
  elapsed_ms: number;
  max_run_seconds: number;
  result: RunResult | null;
  error: RunError | null;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
  };
}
