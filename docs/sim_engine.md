# PALADIN Simulation Engine

**Date:** 1 December 2026 · **Status:** descriptive engineering and accuracy audit of the current working tree; not a specification, promise, or approval.
**Source of truth:** `backend/app/api/analysis.py`, supported by `backend/app/api/models.py` and `frontend/src/App.tsx`.
**Tests:** `backend/tests/test_discrete_time_simulation.py`, `backend/tests/test_analysis_api.py`.
**Line numbers:** refer to the files as read on 1 December 2026 and may move as the code changes.

---

## 1. What this engine is

`analysis.py::simulate` (`analysis.py:1011-1463`) is a **deterministic, bounded, discrete-time capacity/queueing heuristic** over an architecture draft. Together with `analysis.py::_validate` (`521`) it provides reproducible, relative what-if analysis: bottleneck detection, queue buildup, one-tick cascading failures, rule-based architecture review, and chaos experiments.

It is **not**:

- a physics-accurate simulator;
- production capacity planning or a sizing tool;
- a real network simulation;
- an LLM (no provider call is made anywhere in this flow).

The output is a `SimulationResult` (`backend/app/api/models.py`) containing per-node load and latency breakdowns, per-tick time series, events, bottlenecks, a 15-check validation summary, a coarse cost estimate, and the IDs killed by chaos. Its purpose is to make relative comparisons ("did this patch improve things?") repeatable and explainable, not to predict absolute production behaviour.

---

## 2. Design intent and accuracy stance

"As accurate as possible" here means: internally consistent, deterministic, explainable, bounded, and conservative about what is claimed.

- The graph schema is frozen and has no first-class simulation fields (`analysis.py:1-8`). Capacity, hourly cost, latency, replicas, and flags live in the free-form string `attributes` map. Unparseable or invalid numeric strings fall back to a per-type default via `effective_attributes` (`238-266`); the draft itself is **never mutated**.
- A plain write is **not** treated as critical data-loss risk. Transaction risk requires an explicit opt-in flag (`_is_durable` / `_is_transactional` / `_requires_transaction`, `analysis.py:331-356`; rule 4.2 at `870-915`).
- Cost analysis is deliberately separated from the simulation estimate: `/api/cost` uses live AWS pricing, while `SimulationResult.estimated_cost_usd` is computed from the default/string `hourly_cost_usd` values. When a live price is unavailable, `analysis.py::analyze_cost` logs a warning and uses 0 for that service (`_svc_unavailable`, `1476-1480`).
- All randomness-free inputs make the engine reproducible: the same draft, RPS, duration, and chaos events produce the same result.

---

## 3. Inputs and defaults

`backend/app/api/models.py:53-68` bounds the request:

| Field | Bound |
|---|---|
| `peak_rps` | `> 0` and `<= 10,000,000` (default 1000) |
| `duration_s` | `1..86400` inclusive (default 60) |
| `chaos_events[].type` | `kill_node`, `network_latency`, `region_outage` |
| `chaos_events[].latency_ms` | `0..60000` inclusive (default 0) |

Relevant string attributes are `capacity_rps`, `hourly_cost_usd`, `latency_ms`, `replicas`, and the optional `max_buffer_size`; validation also reads flags such as `durable`, `transaction`, `region`, `jwt_validation`, and `read_replicas` from the same map.

Exact backend defaults from `analysis.py:45-73`:

| Type | `capacity_rps` | `hourly_cost_usd` | `latency_ms` |
|---|---:|---:|---:|
| `client` | 5000 | 0.00 | 5 |
| `api_gateway` | 3000 | 0.08 | 10 |
| `load_balancer` | 8000 | 0.12 | 5 |
| `service` | 1000 | 0.10 | 25 |
| `worker` | 3000 | 0.06 | 40 |
| `database` | 800 | 0.25 | 15 |
| `cache` | 5000 | 0.12 | 2 |
| `message_queue` | 4000 | 0.09 | 8 |
| `object_storage` | 2000 | 0.05 | 30 |
| `cdn` | 10000 | 0.085 | 3 |
| `auth_provider` | 1500 | 0.07 | 20 |
| `search_index` | 1200 | 0.18 | 35 |
| `scheduler` | 300 | 0.04 | 50 |
| `external_service` | 1000 | 0.02 | 80 |
| `dns` | 100000 | 0.00 | 5 |
| `waf` | 10000 | 0.00 | 5 |
| `nat_gateway` | 10000 | 0.045 | 2 |
| `vpc_endpoint` | 10000 | 0.01 | 2 |
| `serverless_function` | 5000 | 0.00 | 50 |
| `container_platform` | 3000 | 0.10 | 20 |
| `stream_platform` | 5000 | 0.05 | 10 |
| `data_warehouse` | 500 | 0.25 | 200 |
| `notification_service` | 5000 | 0.00 | 30 |
| `observability` | 5000 | 0.03 | 20 |
| `secrets_manager` | 5000 | 0.00 | 10 |
| `backup_service` | 1000 | 0.00 | 100 |

`replicas` defaults to `"1"` for **all** types (`analysis.py:46-73`).

`frontend/src/app/simulationDefaults.ts` mirrors the idea but **currently diverges** from the backend: `worker` 500 vs 3000, `cdn` 0.15 vs 0.085, `dns` 0.50 vs 0.00, `waf` 5.00 vs 0.00, `serverless_function` 0.20 vs 0.00, `notification_service` 0.50 vs 0.00, `secrets_manager` 0.40 vs 0.00, and `backup_service` 0.05 vs 0.00. `withSimulationDefaults` (`simulationDefaults.ts:67`) fills missing keys before the POST (see `App.tsx:861`), so UI-driven simulations can differ from direct API simulations with the same original draft. Stored values are not overwritten.

---

## 4. Exact constants

| Constant | Value | Location / use |
|---|---:|---|
| `MONTHLY_HOURS` | 730 | `analysis.py:43`; cost analysis month scaling |
| `MAX_REPLICAS` | 20 | `analysis.py:269`; `_replicas` clamps to `1..20` |
| `HIGH_RPS_THRESHOLD` | 1000.0 | `analysis.py:83`; rules 3.3 and 5.2 |
| `WRITE_RPS_THRESHOLD` | 2000.0 | `analysis.py:84`; rule 4.1 |
| `HEALTH_WARNING_PENALTY` | 3 | `analysis.py:85`; health score per failed warning |
| `MAX_HEALTH_WARNING_PENALTY` | 15 | `analysis.py:86`; penalty cap |
| `WAN_LATENCY_PENALTY_MS` | 100.0 | `analysis.py:88`; cross-region incoming-edge penalty |
| `KINGMAN_EPSILON` | 0.01 | `analysis.py:89`; **declared but not used by `simulate()`** |
| `CONTENTION_UTILIZATION_THRESHOLD` | 0.9 | `analysis.py:90`; **not used by `simulate()`**; reused by the assistant planner (`assistant.py:16`, `:1033`, `:1453`) |
| `CONTENTION_MIN_MULTIPLIER` | 10.0 | `analysis.py:91`; **declared but not used by `simulate()`** |
| `QUEUE_INSTABILITY_CAP_MS` | 10000.0 | `analysis.py:92`; latency ceiling |
| `MAX_BUFFER_SIZE_DEFAULT` | 1000.0 | `analysis.py:93`; queue buffer fallback |
| `MAX_TIME_SERIES_TICKS` | 600 | `analysis.py:94`; tick budget |
| `MAX_TICK_EVENTS` | 200 | `analysis.py:95`; cap on emitted tick events |

There is also a hardcoded **70 ms** penalty for `us-east` ↔ `eu-west` (`analysis.py:1081-1108`), which overrides the generic 100 ms WAN constant for that pair. The Kingman/contention constants above are historical: the old contention-latency test (`test_discrete_time_simulation.py:101-125`) is stale because no utilization multiplier is applied in the current tick loop.

---

## 5. Tick model and core formulas

Source: `analysis.py:1029-1315`, `1343`, `1422`.

- **Tick size:** `tick_seconds = max(1, ceil(duration_s / 600))`, `ticks = ceil(duration_s / tick_seconds)` (`1034-1035`). The final tick timestamp is clamped to `duration_s` (`1212`).
- **Ingress:** components with no incoming edges; if none exist, all components. `peak_rps` is split **equally** across ingress every tick (`1029-1032`, `1213-1215`). Load is constant across ticks.
- **Replicas/capacity:** `replicas = clamp(parse(replicas), 1, 20)`; `capacity = max(1.0, capacity_rps * replicas)` (`272-287`). Killed nodes have capacity forced to 0 (`1178-1180`).
- **Utilisation/failure:** `utilization = min(load / capacity, 100)`; `failed = utilization > 1.0`. When `capacity <= 0`, utilisation is 100 if there is load or the node was killed, and failure is `load > 0 or killed` (`1222-1227`). The stored utilisation is a **ratio**, not a percentage; the UI multiplies it by 100 when displaying it.
- **Queue:** `depth = max(0, queue_depth + (load - worker_capacity) * tick_seconds)`, clamped to `max_buffer_size` (default 1000). Overflow is dropped, accumulated, and reported once per queue while there is event budget (`1232-1254`). Queue drain uses the capacity of direct outgoing `worker` nodes, falling back to the queue's own capacity (`1054-1064`).
- **Capacity drop:** `dropped = load - capacity` when overloaded; `forwarded = capacity`; when `failed`, `forwarded = 0` (`1256-1265`). Dropped RPS in the result is accumulated drops divided by duration (`1344`, `1455`).
- **Latency:** `compute_ms = latency_ms`; `queue_ms = self-queue depth / worker capacity * 1000` plus each incoming queue's depth / its worker capacity * 1000; `network_ms = max(incoming penalties)`; `latency = min(compute + queue + network, 10000)` (`1267-1278`). It is purely additive — **no current utilisation multiplier**.
- **Fan-out:** forwarded load is split across outgoing edges weighted by target capacity; if all weights are zero, it is split evenly (`1294-1303`).
- **Cascade:** if the target failed on the previous tick, forwarding is skipped and an error event `503 ... target circuit breaker open; request rejected.` is emitted (`1303-1315`). This is a one-tick, event-level cascade, not a retry model.
- **Bottleneck / ok:** a node is a bottleneck when `max_utilization > 1.0` (`1343`); `ok = critical_failed == 0 AND no capacity failures` (`1422`). Warning-rule failures do not affect `ok`.

---

## 6. Validation suite and health score

The five tier names are defined at `analysis.py:113-119`:

1. Topology & Routing
2. Security & Access
3. Performance & Scaling
4. Data & Consistency
5. Network & Infrastructure

`_validate` (`521`, recorder at `486`) emits exactly 15 checks:

| ID | Severity | Short meaning | File refs |
|---|---|---|---|
| 1.1 | critical | Direct client↔database/object-storage edge (either direction) | `analysis.py:161-199`, `:551-571` |
| 1.2 | critical | Orphaned queue with no downstream worker | `:573-592` |
| 1.3 | critical | API/service dead end with no valid downstream dependency | `:594-613` |
| 1.4 | warning | Object storage without a CDN (or `cdn` flag) | `:615-635` |
| 2.1 | critical | Client directly connected to a database | `:637-661` |
| 2.2 | warning | Multiple APIs/services but no API gateway | `:663-678` |
| 2.3 | critical | Client→API traffic without auth mechanism/provider | `:680-708` |
| 3.1 | critical | Throughput overflow at a bottleneck node | `:710-736` |
| 3.2 | critical | Queue ingress exceeds downstream worker capacity (BFS) | `:738-770` |
| 3.3 | warning | Single replica on an API/database hot path at ≥1000 RPS | `:772-796` |
| 3.4 | warning | Synchronous image/email slow-process call from an API/service | `:798-824` |
| 4.1 | warning | Write imbalance (>2000 write RPS) without read replicas or cache | `:826-868` |
| 4.2 | critical | Non-durable queue, or an explicit transaction requirement unmet | `:870-915` |
| 5.1 | warning | Cross-region synchronous call (explicit component regions) | `:917-952` |
| 5.2 | critical | Missing load balancer for a multi-client or high-traffic API | `:954-984` |

Health formula (`analysis.py:986-1008`), with `clamp` implemented as `max(0, min(100, ...))`:

```
critical_ratio = 100 * critical_passed / critical_total   # 100 if no critical checks
warning_penalty = min(15, 3 * warning_failed)
health_score = int(clamp(round(critical_ratio - warning_penalty), 0, 100))
```

Observed **86 → 94** case: once critical checks and capacity failures are fixed, only two warning failures remain — 2.2 (missing API gateway) and 3.4 (synchronous slow process) — so `100 - 2 * 3 = 94`. Because `ok` ignores warnings, the refactor loop stops at 94 even though the health score is below 100. Rule 5.2 is **critical**, not a warning.

---

## 7. Chaos engineering

Chaos events are applied before the tick loop (`analysis.py:1110-1188`):

- **`kill_node`** targets a component ID or a group ID and forces that component's capacity to 0; killed IDs are returned in `chaos_killed_node_ids` (`1462`).
- **`network_latency`** adds the requested milliseconds to the incoming-edge penalty of the matching edge's target, or to all incoming penalties of a node/group; negative values are rejected by the request model.
- **`region_outage`** kills components matched by group ID/name or by resolved region key.

All injected events are echoed in the event stream at `t=0` with severity `error` for kills/outages and `warning` for latency (`analysis.py:1329-1338`). Downstream nodes see `503 ... circuit breaker open` events on the following tick when forwarding to a previously failed target (`1303-1315`).

Region resolution uses explicit `region` attributes first, then region-named groups (`_region` / `_group_region`, `analysis.py:409-439`; simulation setup `1066-1127`; region→component map `1117-1127`). **Rule 5.1 uses explicit component regions only** (`analysis.py:927-928`), so group-derived regions can affect latency penalties but not that rule.

UI controls: chaos event assembly at `frontend/src/App.tsx:1756-1766`; the Chaos panel at `App.tsx:2487-2562`, including kill toggles, latency inputs, and the "Chaos impact" readout.

---

## 8. Accuracy: what it does well

- Deterministic and reproducible: same draft + inputs + chaos events → same result, with no LLM or network dependency.
- Capacity math is explicit: defaults, replicas, and clamps are visible and documented (`effective_attributes`, `_capacity`, `_replicas`).
- Bounded queue/drop accounting with a configurable `max_buffer_size` and explicit overflow events.
- Capacity-weighted fan-out rather than an arbitrary even split when targets differ.
- One-tick cascading failure signalling via 503 events.
- Explicit latency decomposition into compute, queue, and network components, capped at 10 s.
- 15 named review rules across five tiers, each with status, severity, message, recommendation, and affected IDs.
- Chaos injection with echoed events and killed-node IDs.
- Resource bounds on ticks (600), tick events (200), replicas (20), buffer size (1000), latency (10 s), and request values.
- Per-tick time-series telemetry for load, latency, queue depth, utilisation, and failed flags.
- Does not mutate the caller's draft.

---

## 9. Accuracy limits / NOT modeled

- No real queueing theory: no M/M/1, arrival/service variance, or p95/p99 latency; latency is additive with no utilisation multiplier.
- No real network: no bandwidth, jitter, packet loss, retries, backoff, or TLS handshake cost; only a flat per-edge region penalty (70 ms for us-east↔eu-west, 100 ms otherwise).
- Static capacity/cost/latency constants; no calibration against measured service benchmarks.
- Constant load every tick: no ramp-up, bursts, diurnal patterns, or request arrival randomness.
- Ingress is split equally among ingress nodes; no routing policy or weighted client distribution.
- Cycles are tolerated by the traversal order but not modelled as feedback loops.
- No autoscaling, no health recovery, and no stateful failure or repair over time.
- No storage IOPS, CPU, memory, thread-pool, connection-pool, or database-lock modelling.
- Security findings are a separate `/api/security` controller; they do not affect the simulation health score.
- Simulation cost uses hardcoded/default `hourly_cost_usd` strings, not live AWS pricing (that is `/api/cost`).
- Health-score warning penalties are not surfaced as a formula in the UI.

---

## 10. Known accuracy debt / stale areas

- **Dead contention constants:** `KINGMAN_EPSILON`, `CONTENTION_UTILIZATION_THRESHOLD`, and `CONTENTION_MIN_MULTIPLIER` are declared at `analysis.py:89-91` but unused by `simulate()`. The old contention test at `backend/tests/test_discrete_time_simulation.py:101-125` expects a `10x` multiplier that the current engine does not calculate.
- **WAN test mismatch:** `test_discrete_time_simulation.py:128-146` expects `>= 100ms` for us-east↔eu-west, but the current special case adds 70 ms (`analysis.py:1081-1108`).
- **Frontend/backend default divergence:** worker 500 vs 3000, cdn 0.15 vs 0.085, dns 0.50 vs 0.00, waf 5.00 vs 0.00, serverless_function 0.20 vs 0.00, notification_service 0.50 vs 0.00, secrets_manager 0.40 vs 0.00, backup_service 0.05 vs 0.00 (`frontend/src/app/simulationDefaults.ts:15-42` vs `analysis.py:45-73`). UI POSTs include the frontend values.
- **Queue-drain disagreement:** the tick loop uses direct outgoing workers (`analysis.py:1054-1064`), while rule 3.2 uses all downstream workers found by BFS (`analysis.py:738-770`); the two can disagree on the same graph.
- **Displayed utilisation on killed nodes:** the backend stores a ratio and forcibly sets 100 for killed nodes (`analysis.py:1222-1227`), while the UI multiplies by 100 (`frontend/src/App.tsx:2332`); a killed node can therefore display 10000% utilisation.
- **Assistant surgery heuristics:** the planner still assumes backend worker capacity 3000 (`backend/app/api/assistant.py:1395-1475`, via `DEFAULT_ATTRIBUTES["worker"]`) and a latency spike threshold of 2000 ms (`assistant.py:687`, `:1499`, `:1527-1529`), independent of the draft's own attributes.

These are descriptive observations about the current tree, not failures to be hidden or thresholds to be lowered.

---

## 11. SpaceX-inspired presentation theme

There is **no literal SpaceX branding, logo, trademarked visual, copied telemetry format, or aerospace physical model** in this repository. No file claims aerospace-grade simulation.

The inspiration is a SpaceX-style **mission-control / flight-telemetry operating console**: dark high-density panels, status colours, live per-tick playback, an event stream with severity, chaos/failure injection, bottleneck alarms, and per-node telemetry. Relevant UI locations:

- Playback controls: `frontend/src/App.tsx:2115-2170` (play/pause, tick scrubber, tick and failed-node readout).
- Live telemetry cards and sparklines: `frontend/src/App.tsx:2398-2451`.
- Event stream with timestamp/severity: `frontend/src/App.tsx:2462-2482`.
- Chaos engineering panel: `frontend/src/App.tsx:2487-2562`.
- Animated packets along edges during playback: `frontend/src/render/edges/ArchitectureEdge.tsx:130-134`.
- Failed-node shake animation: `frontend/app/globals.css:129-146` (with a `prefers-reduced-motion` opt-out).

The theme informs **how data is presented**, not how physics is calculated. The engine remains deterministic and conservative; SpaceX is an inspiration for readability and operational feel, not a claim about the accuracy or provenance of the model.

---

## 12. Future accuracy work (not implemented)

The following are ideas only; none describes current behaviour:

- Align `frontend/src/app/simulationDefaults.ts` with `analysis.py::DEFAULT_ATTRIBUTES`.
- Remove or actually use the dead contention constants and retire the stale contention test.
- Add ramp/burst/diurnal load profiles instead of constant per-tick load.
- Report p95/p99 latency, not just maxima.
- Model retries, backoff, and network loss.
- Unify queue-drain logic between the tick loop and rule 3.2.
- Calibrate capacity defaults against real service benchmarks.
- Make health-score warning penalties explicit in the UI.
