# PALADIN Agent System

**Date:** 1 December 2026 · **Status:** descriptive architectural audit of the current working tree; not a specification, approval, or instruction to change behaviour.
**Source of truth:** `backend/app` (server runtime and request controllers) and `frontend/src/App.tsx` (client-side orchestration and UI state).
**Line numbers:** refer to the files as read on 1 December 2026; they move as the code changes. Where a range matters, the named function is the stable anchor.

---

> **Key point:** there is no literal `Agent` class, agent framework, or agent runtime in `backend/app`. A repository-wide search for `class .*Agent`, `AgentFramework`, `from agents`, and `import agents` returns nothing. In this project "agent" means a **functional controller**: a module-level function (occasionally a class) that owns one responsibility and is called by another controller or by a route. The word is used in this document for audit convenience only; it does not imply a framework, autonomous loop, or persistent agent process.

---

## 1. Scope and terminology

PALADIN's "agents" fall into three groups:

| Group | Lifetime / trigger | Where it runs |
|---|---|---|
| **Long-lived backend runtime** | One per server process; created by `create_app`, started/stopped by the FastAPI lifespan | `backend/app/api/main.py`, `backend/app/api/runs.py`, `backend/app/services/pricing_fetcher.py` |
| **Per-request backend agents** | One invocation per HTTP request (or per run worker) | `backend/app/api/{chat,assistant,generation,analysis,draft_sanitizer}.py`, `backend/app/llm/generate.py`, `backend/app/validation/*` |
| **Offline CLI agents** | Invoked manually from the command line for model exploration, scoring, and reporting; not wired into the API | `backend/app/llm/{scratch_runner,budget}.py`, `backend/app/eval/*` |

A functional agent may call an LLM, but it need not: the simulator, validator, sanitizer, and deterministic refactor planner are functional agents with no LLM call at all. Deterministic checks and LLM output are deliberately separated; where both exist, the deterministic result is the authority (see §8).

The client-side "orchestrator" is `frontend/src/App.tsx`: it decides which endpoint to call, applies patches locally, polls runs, and drives re-simulation and retry. The backend does not push state to the browser.

---

## 2. Long-lived backend runtime components

| Component | Controller | Responsibility |
|---|---|---|
| HTTP app orchestrator | `backend/app/api/main.py::create_app` (`main.py:150-466`) | Builds the FastAPI app; resolves the frozen startup bundle, registers state, middleware, exception handler, and every route. A missing/invalid selected model produces a no-model app rather than a guessed default. |
| Lifecycle | `backend/app/api/main.py::lifespan` (`main.py:171-175`) | Starts `app.state.registry.start_watchdog()` on startup and `stop_watchdog()` on shutdown. |
| Server launcher | `backend/app/api/__main__.py::main` (`__main__.py:12-35`) | Runs `startup_check` before serving, refuses with exit code 2 on `FreezeError`, then starts uvicorn on `127.0.0.1:8000`, `workers=1`, `reload=False`. |
| Startup config gate | `backend/app/api/config.py::startup_check` (`config.py:144-175`) | Loads `freeze.json`, selects the model, verifies the system-prompt hash, reads the generation schema and prompt, and returns an immutable `StartupBundle` with `GenerationConfig`, reasoning transform, run timeout and version metadata. It does **not** load provider credentials. |
| Security/body-size middleware | `backend/app/api/main.py::_security_middleware` (`main.py:196-221`) | Enforces 16 KB bodies by default and 512 KB for `/api/updates`, `/api/simulate`, `/api/cost`, `/api/security`, `/api/assist`; returns `400 invalid_request` when oversized and sets `Cache-Control: no-store` on responses. CORS is registered last and is therefore the outer layer (`main.py:223-229`). |
| LLM client factory | `backend/app/api/main.py::get_client_factory` / inner `factory` (`main.py:120-147`) | Single injectable dependency. Tests can inject `client_factory`; production lazily loads model settings from the frozen model entry and constructs `ChatClient` with the configured timeout. |
| LLM transport | `backend/app/llm/client.py::ChatClient` (`client.py:70-189`): `complete` (`128`), `_request` (`88`), `list_models` (`178`) | Standard-library `urllib` transport for `/chat/completions` and `/models`; maps HTTP 429, timeouts, transport failures, and `finish_reason == "length"` to typed errors; returns `Completion(text, usage, latency_ms, finish_reason)`. Credentials are redacted in `repr`. `list_models` is documented as scratch-phase only. |
| Run registry | `backend/app/api/runs.py::RunRegistry` (`runs.py:57-244`): `create` (`70`), `get` (`107`), `_finish_locked` (`143`), `_evict_locked` (`125`), `_check_timeout_locked` (`161`) | In-memory, lock-protected, one-active-run registry. `create` rejects a second active run with `RunInProgress`; `_finish_locked` writes a terminal state only once; late worker results are discarded; `_evict_locked` retains at most 10 runs; `_check_timeout_locked` enforces `max_run_seconds`. Nothing is persisted to disk. |
| Background generation worker | `backend/app/api/runs.py::RunRegistry._worker` (`runs.py:183-224`) | Daemon thread per run. Marks the record `running`, constructs the client, calls `generate_and_validate`, then writes `succeeded` with a dumped `RunResult` or `failed` with a structured error. All exceptions become `internal_error`. |
| Watchdog | `backend/app/api/runs.py::start_watchdog`, `_watchdog` (`runs.py:228-244`) | Single daemon thread polling every `WATCHDOG_INTERVAL_S = 0.5`; applies the same timeout transition even when nobody is polling the run. |
| Pricing cache | `backend/app/services/pricing_fetcher.py::get_pricing` (`641`), `get_service_pricing` (`725`), `refresh_pricing` (`605`), `_fetch_live_catalog` (`119`) | TTL-cached live AWS price catalogue with a shorter retry interval while offline; `_TEST_CATALOG` supports deterministic tests. `/api/cost` consumes this cache; the simulation does not. |

---

## 3. Per-request backend agents

All entries below are functions or supporting classes in `backend/app`; none is an instance of an agent framework.

| Agent | Controller | Responsibility |
|---|---|---|
| Chat agent | `backend/app/api/chat.py::respond_to_chat` (`29`), `build_chat_messages` (`17`), `CHAT_SYSTEM_PROMPT` (`9`) | Short conversational replies for `/api/chat`. The route maps typed LLM errors to 429/502/504/500 before returning `ChatResponse`. |
| Architecture generation agent | `backend/app/llm/generate.py::generate` (`218`); helpers `validate_reasoning` (`37`), `strip_leading_think_block` (`116`), `_validate` (`143`), `_retry_message` (`183`), `build_messages` (`192`), `_response_format` (`209`) | Up to `max_attempts` strict schema attempts plus bounded timeout retries. `_validate` uses `json.loads` (no fence stripping), the generation JSON Schema, then `ArchitectureDraft`; retries carry only the redacted validation errors. `strip_leading_think_block` is the single configured reasoning transform. |
| Generation→validation orchestrator | `backend/app/api/generation.py::generate_and_validate` (`65-94`) | Calls `generate` once; on `schema_valid`, loads rules, calls `validate_graph`, and returns `RunResult` with report-only issues. Validator issues never enter retry prompts. Maps failure statuses to stable error codes/messages. |
| Graph validator | `backend/app/validation/validators.py::validate_graph` (`245`); checks `_check_disconnected` (`60`), `_check_pairings` (`106`), `_check_sync_cycles` (`137`), `_check_required_links` (`210`) | Deterministic structural issues in fixed order: `check_references()`, disconnected components, type pairings, synchronous cycles, missing required links. Never raises for graph problems. |
| Rule loader | `backend/app/validation/rules.py::load_rules` (`140`), `RuleSet` (`55`) | Loads and semantically checks the pinned pairing/required-link rules from `rules.json`; supplies `rules_version` to run results and health metadata. |
| Design assistant / intent router | `backend/app/api/assistant.py::run_assistant` (`2516-2607`) | Routes each `/api/assist` request: question intent → LLM answer with anti-hallucination guard; refactor intent (only when a simulation is present) → `_run_refactor`; otherwise → LLM answer normalised to `chat`/`small_edit`/`major_redesign`/`review` with a conservative no-mutation fallback on provider failure. |
| Assistant prompt/context | `backend/app/api/assistant.py::build_assistant_messages` (`183`), `ASSISTANT_SYSTEM` (`31`), `ASSISTANT_SCHEMA` (`80`) | Compacts the current draft, simulation, and canvas snapshot into the request messages; pins the response contract and ID-safety rules. |
| Response normalizer | `backend/app/api/assistant.py::_normalize_response` (`528-567`) | Enforces the response contract: at most 20 operations, valid `PatchOperation` models, `chat` clears mutations, `major_redesign` clears operations and synthesises a prompt from the user message, empty-canvas `small_edit` is promoted to `major_redesign`, and `small_edit` with no usable operations becomes `chat`. |
| Generated-ID sanitizer | `backend/app/api/assistant.py::_clean_generated_id` (`317`), `_canonical_generated_id` (`323`), `_sanitize_generated_ids` (`512`) plus the remap helpers at `335-525` | Cleans/truncates/canonicalises model-generated IDs and endpoint references so patches cannot point at invented IDs or malformed prefixes. |
| Anti-hallucination guard | `backend/app/api/assistant.py::_simulation_is_perfect` (`617`), `_guard_healthy_response` (`627`), `_canvas_graph_has_direct_bypass` (`644`) | Prevents "structurally sound" claims when a live client-to-storage bypass exists, and replaces broken-claim phrasing when the simulation is perfect. |
| Refactor detector | `backend/app/api/assistant.py::_is_refactor_request` (`669`), `_REFACTOR_INTENT` (`602`) | Requires both a non-null `simulation` and a message matching `fix|refactor|bottleneck|scale|cache|resolve` (case-insensitive). |
| Refactorer | `backend/app/api/assistant.py::_run_refactor` (`2372-2513`) | Short-circuits when `simulation.ok`; otherwise builds a deterministic fallback, calls the LLM with the exact `SimulationResult` and computed plan, accepts the LLM patch only if it matches that plan, and otherwise emits the deterministic patch. |
| Surgery planner | `backend/app/api/assistant.py::_graph_surgery_plan` (`1395`) | Derives workers for queue overflow, a cache for high-latency paths, circuit-breaker/fallback routes for failures, and topology repairs from per-tick telemetry. Does not change simulation math. |
| Validation repair builder | `backend/app/api/assistant.py::_comprehensive_repairs` (`945`) | Builds deterministic repairs for validation failures (topology, auth, CDN, data-risk properties, cross-region sync calls, load balancers, and related issues). |
| Plan feasibility | `backend/app/api/assistant.py::_plan_resolution_hard_issues` (`1329`) | Detects issues the planned patch cannot resolve; a non-empty result selects the brute-force fallback instead of the LLM patch. |
| Patch compiler | `backend/app/api/assistant.py::_graph_surgery_operations` (`1612`) | Compiles the `SurgeryPlan` and repairs into concrete `small_edit` `PatchOperation` objects with schema-valid IDs. |
| Plan/LLM gate | `backend/app/api/assistant.py::_operation_signature` (`2334`), `_plan_matches_operations` (`2359`) | Compares candidate LLM operations against the exact deterministic plan; a mismatch is logged and replaced by the deterministic fallback. |
| Fallback responders | `backend/app/api/assistant.py::_brute_force_response` (`2249`), `_graph_surgery_response` (`2286`), `_repair_reply_parts` (`2131`) | Produce patch + reply pairs when the LLM is unavailable, truncated, or does not match the plan. |
| Simulation agent | `backend/app/api/analysis.py::simulate` (`1011-1463`) | Deterministic discrete-time capacity/queue simulation plus chaos injection; returns `SimulationResult` with telemetry, events, bottlenecks, validation, cost estimate, and killed-node IDs. No LLM call. |
| Simulation validator | `backend/app/api/analysis.py::_validate` (`521`), `_ValidationRecorder` (`486`) | Five-tier, 15-rule review suite and health score; feeds `validation` inside `SimulationResult`. |
| Direct bypass detector | `backend/app/api/analysis.py::find_direct_storage_bypasses` (`161`) | Edge-driven detection of client↔database/object-storage connections in both directions; shared by the simulation validator and the assistant guard. |
| Cost/FinOps agent | `backend/app/api/analysis.py::analyze_cost` (`1483`) | Monthly cost estimate from live AWS pricing (`pricing_fetcher`), replicas, payload size, and explicit egress constant; unavailable prices log a warning and contribute 0. Separate from the simulation's coarse `estimated_cost_usd`. |
| Security agent | `backend/app/api/analysis.py::analyze_security` (`1743`) | Rule-based security findings for `/api/security`, including protocol and WAF checks; separate from the simulation health score. |
| Request sanitizer | `backend/app/api/draft_sanitizer.py::sanitize_request_body` (`429`) | Normalises generated draft IDs, aliases, attributes, canvas graph nodes/edges, and simulation references at request boundaries before Pydantic validation. Used by `/api/assist`, `/api/simulate`, `/api/cost`, `/api/security`, and `/api/updates`. |

---

## 4. Offline CLI agents (not active in normal API runtime)

| Agent | Controller | Responsibility |
|---|---|---|
| Scratch runner | `backend/app/llm/scratch_runner.py::run_scratch` (`154`), `main` (`306`) | Unscored, resumable prompt exploration with token-cap ladders and recorded `finish_reason`; cannot see `eval/eval_set.json`. |
| Scored eval runner | `backend/app/eval/runner.py::run_scored` (`306`), `_run_once` (`210`) | Frozen, precondition-gated evaluation runs; refuses before any call on eval-set drift, unmeasured `max_tokens`, or missing harness approval; uses `BudgetedClient` and never reads `scratch/`. |
| Evaluation gate | `backend/app/eval/evaluate.py::evaluate` (`117`), `deterministic_gate` (`158`) | Deterministic predicate evaluation of generated drafts against each eval prompt's rubric. |
| Report generator | `backend/app/eval/report.py::analyse_model` (`257`), `generate_report` (`570`), `main` (`641`) | Aggregates scored records into per-model/per-prompt verdicts and reports; human-label sheets are rendered separately by `render_human_sheet` (`510`). |
| Budget guard | `backend/app/llm/budget.py::BudgetedClient::complete` (`40`) | Wraps an LLM client with a hard call limit; raises `BudgetExhausted` (`14`) instead of making another provider call. Used by the scored runner, not by the API. |

These modules are imported by CLI entry points and tests. `create_app` does not register any of them as routes or background tasks.

---

## 5. Route → agent map

Routes are defined inside `backend/app/api/main.py::create_app`.

| Route | Route function | Call chain |
|---|---|---|
| `POST /api/runs` | `create_run` (`main.py:260-286`) | `RunRequest.model_validate` → `RunRegistry.create` (`runs.py:70`) → daemon `_worker` (`runs.py:183`) → `generate_and_validate` (`generation.py:65`) → `generate` (`generate.py:218`) → `ChatClient.complete` → `_validate` → `validate_graph`. Returns `202 RunAccepted`. |
| `GET /api/runs/{run_id}` | `get_run` (`main.py:446-464`) | `RunRegistry.get` (`runs.py:107`) → `_check_timeout_locked` → `RunStatus` snapshot with optional `RunResult` / `ErrorDetail`. |
| `POST /api/chat` | `chat` (`main.py:329-350`) | `ChatRequest` → `respond_to_chat` (`chat.py:29`) → `build_chat_messages` → `ChatClient.complete` → `ChatResponse`; typed errors mapped to HTTP errors. |
| `POST /api/assist` | `assist` (`main.py:352-396`) | `json.loads` → `sanitize_request_body` (`draft_sanitizer.py:429`) → `AssistantRequest.model_validate` → threadpool `run_assistant` (`assistant.py:2516`) → question/refactor/intent branch → `_normalize_response` and guards → `AssistantResponse`. |
| `POST /api/simulate` | `simulate_architecture` (`main.py:398-412`) | `sanitize_request_body` → `SimulationRequest.model_validate` (`models.py:62`) → `analysis.simulate` (`analysis.py:1011`) → `_validate` (`521`) → `SimulationResult`. No LLM. |
| `POST /api/cost` | `cost_analysis` (`main.py:414-428`) | `sanitize_request_body` → `CostRequest` → `analysis.analyze_cost` (`1483`) → `get_pricing` / `get_service_pricing` → `CostResult`. No LLM. |
| `POST /api/security` | `security_analysis` (`main.py:430-444`) | `sanitize_request_body` → `SecurityRequest` → `analysis.analyze_security` (`1743`) → `SecurityResult`. No LLM. |
| `POST /api/updates` | `update_architecture` (`main.py:288-327`) | `sanitize_request_body` → `UpdateRequest` → synthesised "targeted update" prompt → `RunRegistry.create` → the same generation worker as `/api/runs`. This route exists in the API and in `frontend/src/api/client.ts:84` (`updateArchitecture`), but `frontend/src/App.tsx` does not call it. |

`GET /api/health` (`main.py:237-258`) reports model/version/timeout metadata and returns 503 with `no_model_selected` when no model is configured.

---

## 6. Execution flow — build a system

1. **Prompt enters the assistant.** `frontend/src/render/PromptBox.tsx` → `frontend/src/App.tsx::sendChatMessage` (`App.tsx:1479-1638`) → `frontend/src/api/client.ts::sendAssistant` (`client.ts:123`) → `POST /api/assist`. The request carries the message, last eight chat turns, current draft (or `null` on an empty canvas), a canvas snapshot, selection, and the latest simulation.
2. **Server-side intake.** `main.py::assist` sanitises with `sanitize_request_body` (`draft_sanitizer.py:429`), validates `AssistantRequest`, and runs `run_assistant` in a threadpool. `run_assistant` builds messages with `build_assistant_messages`, calls `ChatClient.complete` with `ASSISTANT_SCHEMA`, and the model returns one structured object. The `kind` field (`chat`, `small_edit`, `major_redesign`, `review`) is the intent classification; the contract and intent rules are in `ASSISTANT_SYSTEM` (`assistant.py:31-78`) and are enforced by `_normalize_response` (`528`). No separate classifier model or agent is invoked.
3. **`major_redesign` → full generation.** `App.tsx:1563-1574` calls `submit` (`App.tsx:904`) with `response.redesign_prompt` (or the user text). `submit` calls `client.ts::createRun` → `POST /api/runs` → `RunRegistry.create` → `_worker` → `generate_and_validate` → `generate` → `ChatClient.complete` → strict `_validate` (`generate.py:143`) → `validate_graph` (`validators.py:245`). The response is accepted as `202` immediately; the browser polls `GET /api/runs/{run_id}` via `client.ts::getRun` (`205`) and `App.tsx::poll` (`822`). On `succeeded`, `poll` enriches the draft with `withSimulationDefaults`, checks that components exist, runs layout, and commits with `prepareCommit` (`App.tsx:883`).
4. **Update on a non-empty canvas:** `App.tsx:1573` synthesises the run prompt with `buildUpdatePrompt(entry.draft, prompt)` (`App.tsx:595`). `/api/updates` is available on the server (and exposed by `client.ts`) but is **not** used by `App.tsx`; major redesign goes through `/api/runs` with that synthesised prompt.
5. **`small_edit` patch proposal path.** For a non-empty canvas, `App.tsx:1552-1560` stores `{operations, summary}` in `pendingProposal` and shows the reply; accepting the proposal calls `normalizeDraftForAnalysis(applyPatchOperations(entry.draft, operations))` (`App.tsx:1456`) and `commitStructure`. On an empty canvas (and for a `review` with operations on an empty canvas), `App.tsx:1516-1550` auto-applies the patch locally; if the result has no components, it reports failure instead of claiming a change. `_normalize_response` also promotes empty-canvas `small_edit` to `major_redesign` server-side (`assistant.py:554-561`), so generation is the usual empty-canvas build path.
6. **Manual React Flow edits are local-only.** Canvas handlers such as `connectComponents` (`App.tsx:1040`) and the node/group edit handlers (`App.tsx:1087-1147`) call `commitStructure` with a locally modified draft. They do not call an assistant or generation endpoint. The backend never receives those edits until a later explicit simulate/assist request includes the resulting draft.

---

## 7. Execution flow — run simulation

1. **Buttons:** the Simulation panel's run action (`App.tsx:2118`) and the Chaos panel's `run-chaos-simulation` (`App.tsx:2495`) both call `App.tsx::handleRunSimulation` (`1768`). Chaos toggles are collected into `chaosEvents` at `App.tsx:1756-1766`.
2. **Client validation:** `normalizeDraftForAnalysis(entry.draft)` (`1769`) then `validateDraftForAnalysis(draft)` (`1770`); a validation error is shown locally and no request is sent. Otherwise `client.ts::runSimulation` (`151`) POSTs to `/api/simulate`.
3. **Server intake:** `main.py::simulate_architecture` (`399`) parses JSON, applies `sanitize_request_body`, validates `SimulationRequest` (`models.py:62`: `peak_rps` in `(0, 10_000_000]`, `duration_s` in `1..86400`, chaos types `kill_node|network_latency|region_outage`, `latency_ms` in `0..60000`), and calls `analysis.simulate` (`1011`).
4. **Simulation:** `simulate` builds the graph and ingress set (`1014-1032`), computes tick size and per-type attributes/capacities (`1034-1064`), resolves regions and WAN penalties (`1066-1108`), applies chaos (`1110-1188`), then runs the bounded tick loop (`1211-1315`): load split, utilisation/failure, queue depth and overflow drops, forwarded load, latency decomposition, capacity-weighted fan-out, and one-tick cascade skips.
5. **Validation and result:** `_validate` (`1396` → `521`) produces the 15-rule `ValidationSummary`; `ok = validation.critical_failed == 0 and not any_failed_by_capacity` (`1422`); `SimulationResult` is assembled at `1451-1463` and returned directly to the client.
6. **Frontend state:** `setSimulation(result)`, playback reset, dashboard switch (`App.tsx:1780-1784`). Playback, telemetry, and events are all derived from that one result.

**No LLM is involved at any step of this flow.** The simulation reads string attributes and the frozen graph; it does not call `ChatClient`, `generate`, or `run_assistant`.

---

## 8. Execution flow — Fix bottlenecks

1. **Button gate.** `App.tsx:1848-1851` computes `hasFixableIssues` from `simulation.bottlenecks.length > 0` or a failed critical validation check; the "Fix bottlenecks" button (`App.tsx:2298-2303`) is also disabled while chat/simulation work is busy or the document is locked. `runRefactorAgent` (`1641`) additionally requires a non-null simulation and no concurrent refactor. Warnings alone do not enable the button; `simulation.ok === false` caused only by warnings is not itself a fix trigger.
2. **Fixed prompt and attempt budget.** `REFACTOR_PROMPT = 'Fix the bottlenecks.'` and `REFACTOR_MAX_ATTEMPTS = 3` (`App.tsx:364-365`). Retries append a "Retry n/3" prefix (`1678-1680`) but the first request always uses the fixed prompt.
3. **Assistant route.** `client.ts::sendAssistant` → `/api/assist` → `run_assistant` (`assistant.py:2516`). `_is_refactor_request` (`669`) matches the fixed prompt against `_REFACTOR_INTENT` (`602`) and requires a simulation, so the request goes to `_run_refactor` (`2372`) and is wrapped in `_guard_healthy_response`.
4. **Deterministic core.** `_run_refactor` returns a no-op `chat` response immediately when `simulation.ok` is true (`2380-2386`). Otherwise it calls `_graph_surgery_plan` (`1395`), whose repairs come from `_comprehensive_repairs` (`945`); `_plan_resolution_hard_issues` (`1329`) can force `_brute_force_response` (`2249`), and `_graph_surgery_operations` (`1612`) compiles the plan into patch operations (`_graph_surgery_response`, `2286`).
5. **LLM constrained as renderer.** The refactorer still calls `client.complete` (`2475`) with the exact `SimulationResult`, the computed plan, and explicit ID-safety rules. The candidate is accepted only when `_normalize_response` yields `small_edit` with operations that `_plan_matches_operations` (`2359`, using `_operation_signature`, `2334`) matches against the plan. Any exception, mismatch, or empty deterministic patch falls back to the precomputed patch (`2497-2513`).
6. **Local apply, commit, re-simulate, retry.** The frontend applies operations with `applyPatchOperations` (`App.tsx:1694`), commits locally (`1697`), immediately re-runs the simulation via `runSimulationApi` (`1701`), resets playback, and calls `refactorResolved` (`404`, used at `1707`) — true when `after.ok`, or when there are no bottlenecks, health improved, and dropped RPS did not increase. Success stops the loop; otherwise it retries with the updated draft and simulation up to three attempts (`1670-1733`).

---

## 9. Ownership summary

- **Build a system:** the generation agent (`llm/generate.py::generate`) produces the draft; `generation.py::generate_and_validate` and `validation/validators.py::validate_graph` check it; the assistant router (`assistant.py::run_assistant`) decides whether a request becomes a full redesign. `RunRegistry` owns background execution and timeouts.
- **Run simulation:** `analysis.py::simulate` and `analysis.py::_validate` own capacity/queue math, chaos, and the rule-based review. No LLM participates.
- **Fix bottlenecks:** `assistant.py::_run_refactor` is a deterministic refactorer planner (`_graph_surgery_plan` → `_comprehensive_repairs` → `_plan_resolution_hard_issues` → `_graph_surgery_operations`); the LLM is called only as a constrained renderer and is overridden by `_plan_matches_operations` unless it reproduces the plan.
- **Frontend:** `frontend/src/App.tsx` orchestrates patch application, commit, polling, playback, re-simulation, and the three-attempt retry loop. It holds the working draft locally; the backend does not push updates to it.
