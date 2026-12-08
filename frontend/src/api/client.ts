/**
 * The only runtime module that talks to the local backend.
 *
 * The origin is a single configured loopback constant. No credential, no
 * provider endpoint and no environment-supplied URL is read here. Callers map
 * transport failures and missing runs to their own error state.
 */

import type {
  AnalyzeAllRequest,
  AnalyzeAllResult,
  ApiErrorPayload,
  ArbitrationRequest,
  ArbitrationResult,
  AssistantRequest,
  AssistantResponse,
  ChatResponse,
  ChatTurn,
  CostRequest,
  CostResult,
  CreateRunResponse,
  GetRunResponse,
  PatchOperation,
  SecurityJobAccepted,
  SecurityJobStatus,
  SecurityRequest,
  SimulationRequest,
  SimulationResult,
  UpdateRunRequest,
} from './types';
import type { ArchitectureDraft } from '../types/architecture.generated';
import {
  normalizeAssistantRequest,
  normalizeDraftAndChaos,
  normalizeDraftForAnalysis,
} from '../app/draftNormalization';

const LOCAL_BACKEND_ORIGIN = 'http://127.0.0.1:8000';
const RUNS_PATH = '/api/runs';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function readError(response: Response): Promise<ApiRequestError> {
  let code = 'internal_error';
  let message = 'The local backend returned an error.';

  try {
    const body = (await response.json()) as Partial<ApiErrorPayload> | null;
    const detail = body?.error;
    if (detail !== undefined && detail !== null && typeof detail === 'object') {
      if (typeof detail.code === 'string' && detail.code.length > 0) {
        code = detail.code;
      }
      if (typeof detail.message === 'string' && detail.message.length > 0) {
        message = detail.message;
      }
    }
  } catch {
    // Keep the fixed defaults when the error body is not JSON.
  }

  return new ApiRequestError(response.status, code, message);
}

export async function createRun(prompt: string): Promise<CreateRunResponse> {
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}${RUNS_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  if (!response.ok) {
    throw await readError(response);
  }
  return (await response.json()) as CreateRunResponse;
}

export async function createUpdateRun(
  request: string,
  currentArchitecture: ArchitectureDraft,
): Promise<CreateRunResponse> {
  const body: UpdateRunRequest = {
    request,
    current_architecture: normalizeDraftForAnalysis(currentArchitecture),
  };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/updates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as CreateRunResponse;
}

export async function sendChat(
  messages: ChatTurn[],
  architectureContext?: string,
): Promise<ChatResponse> {
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      ...(architectureContext ? { architecture_context: architectureContext } : {}),
    }),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ChatResponse;
}

export class AssistantJsonParseError extends Error {
  readonly raw: string;
  constructor(raw: string) {
    super('Failed to render the diagram. The AI returned invalid JSON.');
    this.name = 'AssistantJsonParseError';
    this.raw = raw;
  }
}

function unwrapAssistantResponse(value: unknown, depth = 0): AssistantResponse | null {
  if (depth > 2 || value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (kind !== 'chat' && kind !== 'small_edit' && kind !== 'major_redesign' && kind !== 'review') return null;
  const operations = Array.isArray(record.operations) ? (record.operations as PatchOperation[]) : [];
  const reply = typeof record.reply === 'string' ? record.reply : '';
  const redesignPrompt =
    typeof record.redesign_prompt === 'string'
      ? record.redesign_prompt
      : typeof (record as any).redesignPrompt === 'string'
        ? (record as any).redesignPrompt
        : null;
  return {
    kind,
    reply,
    operations,
    redesign_prompt: redesignPrompt,
  };
}

function recoverNestedAssistantResponse(parsed: AssistantResponse): AssistantResponse {
  if (parsed.kind !== 'chat') return parsed;
  if (Array.isArray(parsed.operations) && parsed.operations.length > 0) return parsed;
  if (typeof parsed.redesign_prompt === 'string' && parsed.redesign_prompt.trim()) return parsed;
  const reply = parsed.reply?.trim();
  if (!reply || !(reply.startsWith('{') && reply.endsWith('}'))) return parsed;
  try {
    const inner = JSON.parse(reply) as unknown;
    const recovered = unwrapAssistantResponse(inner);
    if (!recovered) return parsed;
    // Only recover if inner carries actionable structure or is a meaningful non-chat response.
    if (recovered.kind !== 'chat') return recovered;
    if (recovered.operations.length > 0) return recovered;
    if (typeof recovered.redesign_prompt === 'string' && recovered.redesign_prompt.trim()) return recovered;
    return parsed;
  } catch {
    return parsed;
  }
}

export async function sendAssistant(request: AssistantRequest): Promise<AssistantResponse> {
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/assist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(normalizeAssistantRequest(request)),
  });
  if (!response.ok) throw await readError(response);
  const raw = typeof (response as any).text === 'function'
    ? await response.text()
    : JSON.stringify(await response.json());
  let parsed: AssistantResponse & { nodes?: unknown; edges?: unknown };
  try {
    parsed = JSON.parse(raw) as AssistantResponse & { nodes?: unknown; edges?: unknown };
  } catch (cause) {
    console.error('[assist] invalid JSON response', raw, cause);
    throw new AssistantJsonParseError(raw);
  }
  const recovered = recoverNestedAssistantResponse(parsed as AssistantResponse);
  const nodes = (recovered as any).nodes ?? (parsed as any).nodes;
  const ops = (recovered as any).operations;
  const hasNodes = Array.isArray(nodes) ? nodes.length > 0 : false;
  const hasOps = Array.isArray(ops) ? ops.length > 0 : false;
  if (!hasNodes && !hasOps && recovered.kind !== 'chat' && recovered.kind !== 'major_redesign') {
    console.error('[assist] nodes/operations missing or empty', raw);
  }
  if (Array.isArray(nodes) && nodes.length === 0) {
    console.error('[assist] nodes array is empty', raw);
  }
  return recovered;
}

export async function runSimulation(
  currentArchitecture: ArchitectureDraft,
  peakRps: number,
  durationS: number,
  chaosEvents: SimulationRequest['chaos_events'] = [],
): Promise<SimulationResult> {
  const normalized = normalizeDraftAndChaos(currentArchitecture, chaosEvents);
  const body: SimulationRequest = {
    current_architecture: normalized.draft,
    peak_rps: peakRps,
    duration_s: durationS,
    ...(normalized.chaosEvents.length > 0 ? { chaos_events: normalized.chaosEvents } : {}),
  };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as SimulationResult;
}

export async function analyzeAll(
  currentArchitecture: ArchitectureDraft,
  peakRps = 1000,
  durationS = 3600,
  chaosEvents: SimulationRequest['chaos_events'] = [],
  averagePayloadSizeKb = 1,
): Promise<AnalyzeAllResult> {
  const normalized = normalizeDraftAndChaos(currentArchitecture, chaosEvents);
  const body: AnalyzeAllRequest = {
    current_architecture: normalized.draft,
    peak_rps: peakRps,
    duration_s: durationS,
    average_payload_size_kb: averagePayloadSizeKb,
    ...(normalized.chaosEvents.length > 0 ? { chaos_events: normalized.chaosEvents } : {}),
  };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/analyze-all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as AnalyzeAllResult;
}

export async function arbitratePatch(
  currentArchitecture: ArchitectureDraft,
  proposedPatch: PatchOperation[],
  peakRps = 1000,
  durationS = 3600,
  chaosEvents: SimulationRequest['chaos_events'] = [],
  averagePayloadSizeKb = 1,
): Promise<ArbitrationResult> {
  const normalized = normalizeDraftAndChaos(currentArchitecture, chaosEvents);
  const body: ArbitrationRequest = {
    current_architecture: normalized.draft,
    proposed_patch: proposedPatch,
    peak_rps: peakRps,
    duration_s: durationS,
    average_payload_size_kb: averagePayloadSizeKb,
    ...(normalized.chaosEvents.length > 0 ? { chaos_events: normalized.chaosEvents } : {}),
  };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/arbitrate-patch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ArbitrationResult;
}

export async function analyzeCost(
  currentArchitecture: ArchitectureDraft,
  peakRps = 1000,
  durationS = 3600,
  averagePayloadSizeKb = 1,
): Promise<CostResult> {
  const body: CostRequest = {
    current_architecture: normalizeDraftForAnalysis(currentArchitecture),
    peak_rps: peakRps,
    duration_s: durationS,
    average_payload_size_kb: averagePayloadSizeKb,
  };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/cost`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as CostResult;
}

export async function startSecurityAnalysis(
  currentArchitecture: ArchitectureDraft,
): Promise<SecurityJobAccepted> {
  const body: SecurityRequest = { current_architecture: normalizeDraftForAnalysis(currentArchitecture) };
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}/api/security`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as SecurityJobAccepted;
}

export async function getSecurityAnalysis(jobId: string): Promise<SecurityJobStatus> {
  const response = await fetch(
    `${LOCAL_BACKEND_ORIGIN}/api/security/${encodeURIComponent(jobId)}`,
    { method: 'GET' },
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as SecurityJobStatus;
}

export async function getRun(runId: string): Promise<GetRunResponse> {
  const response = await fetch(`${LOCAL_BACKEND_ORIGIN}${RUNS_PATH}/${encodeURIComponent(runId)}`, {
    method: 'GET',
  });
  if (!response.ok) {
    throw await readError(response);
  }
  return (await response.json()) as GetRunResponse;
}
