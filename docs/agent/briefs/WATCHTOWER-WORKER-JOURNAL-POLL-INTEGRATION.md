# Implementation brief — worker journal in `coordinator.poll-triggers`

**Status:** ✅ Done (`WATCHTOWER-WORKER-JOURNAL-POLL-01`, `bc52938`, runtime **0.1.3+**)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WORKER-JOURNAL-POLL-01`  
**Blocks:** `wt watch` reacting to **real** implementer/reviewer outcomes (`handoff`, `blocked`, `accept`, `reject`) on live lanes  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WATCH-CA13-01`** (mechanical watch loop shipped); **`WATCHTOWER-RT-NVB-EXEC-02`** (lane NVB execution); lane on **runtime ≥ 0.1.2** with working `coordinator.poll-triggers`

---

## Problem statement

**Normative:** `docs/spec/v1.md` §7 / §9 — authoritative worker lifecycle events live in **`state/worker-events.jsonl`**. The lane watcher must consume those appends **once**, in bounded pages, without inferring lifecycle from tmux scrollback (`knowledge/guides/durable-worker-events.md`).

**Shipped today:**

- `wt watch` runs **`coordinator.poll-triggers`** every 150 s via `LaneTaskRunner` (**`WATCHTOWER-WATCH-CA13-01`**).
- The **packaged** scan (`runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.ts`) reads **only** `coordinator/journal/coordinator-events.jsonl` (`journalPathFor` in `coordinatorWatchTaskContracts.ts`).
- **Nothing** merges or polls `state/worker-events.jsonl`, so Mediora worker verdicts never become poll **candidates** and the mechanical tick stays **`no-work`** on an empty coordinator journal.

**Path drift (must resolve in this brief):**

| Source | Path |
| --- | --- |
| **`docs/spec/v1.md` (wins)** | `state/worker-events.jsonl` |
| `IndexBuildComposition`, `StatusLaneInputReader`, `AGENTS.md` | `state/worker-events.jsonl` |
| `gitAcceptanceOwnership.ts` | `coordinator/journal/worker-events.jsonl` |
| `knowledge/guides/durable-worker-events.md` | `coordinator/worker-events.jsonl` (legacy prose) |

Pick **one canonical relative path** aligned with **v1.md**, fix or document mismatches in the same change set, and do not silently invent a fourth layout.

**Immutable runtime:** Any change to the packaged poll handler, task schemas, or profile-visible behaviour requires a **new runtime version** (e.g. **0.1.3**) and operator **`wt upgrade`** — same pattern as **0.1.2** profile work.

---

## Pre-flight

**Unix account (mandatory):** Follow [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md). Use `sudo -iu kavan` when `whoami` ≠ `kavan`; hand off with **`kavan:kavan` ownership**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb dist && npm install -g ./dist && wt version --json'
```

Confirm Mediora prerequisite (adjust if your lane version differs):

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && \
  node ~/Projects/watchtower/spec/integration/support/stagedLaneTaskProbe.mjs "$(npm root -g)/watchtower" \
  "$PWD/.watchtower/lanes/m1-server-platform" coordinator.poll-triggers'
```

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/v1.md` §7.2, §9, §11.4 (worker-events gap), §12 if env contract changes
3. `docs/spec/coordinator-automation.md` §5–6, §14 (watcher queue, single cursor)
4. `runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.ts`, `coordinatorWatchTaskContracts.ts`, `CoordinatorWatchTaskHandler.js`
5. `src/foundation/index/runtime/journalWindowReader.ts` (CA-03 bounded reader)
6. `src/foundation/lane/coordinator/queue/WatcherPoller.ts`, `CursorManager.ts`, `laneTaskTriggerIngest.ts`, `queuePorts.ts`
7. `src/foundation/task/watch/ForegroundWatchMechanicalCycle.ts`, `watchTriggerRouting.ts`
8. `spec/foundation/coordinatorQueue/coordinatorWatchTask.spec.ts`, `watcherCursorIntegration.spec.ts`, `foregroundWatchMechanicalCycle.spec.ts`
9. CA-13 normative intent: `docs/spec/implementation/wt-coordinator-automation/work-batches/CA-13-coordinator-queue-cursor-replay-and-watcher-integration.md`

**Ecosystem pin:** `1.0.0-alpha` (`nira.json`).

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | Extend **`wt:coordinator:poll-triggers`** (and supporting contracts/schemas) so a bounded poll surfaces **worker lifecycle** records from the **canonical** worker journal, merged into the existing candidate stream **without** unbounded reads or caller-supplied paths. Release **runtime 0.1.3** (or next patch), stage, and document lane upgrade. Prove **`wt watch`** enqueues at least one worker-originated event on a lane with **`state/worker-events.jsonl`** appends. |
| **Out of scope** | `WATCHER_DISPATCH_DEFERRED` / `effect.dispatchBatch`; dequeuing D1–D3 cycles; decision-agent sessions; copying worker lines into `coordinator-events.jsonl` as a side-effect unless normative spec explicitly adopts that model; Mediora product code; heartbeat 60 s vs 150 s status mismatch |
| **Ownership** | `runtime-nvb/handlers/coordinatorWatch/` + task catalog/schemas; shared journal primitives only where CA-03 already owns reads; cursor/queue **only** if CA-13 single-cursor rules require additive, documented fields — keep `src/foundation/task/watch/` thin (no reimplementation of poll) |

---

## Technical direction (investigate; normative spec wins)

Record the chosen design in handoff. Prefer options that preserve **byte-bounded** scans and **fail-closed** cursors:

1. **Dual bounded scan, merged candidates (preferred if cursor model allows)** — Poll worker and coordinator journals with **separate** byte offsets/checkpoints carried in **additive** poll input/result (schema version bump). Merge candidates in deterministic order (document tie-break: e.g. sequence monotonic per stream, then `at`, then `eventId`). `WatcherPoller` / `CursorManager` updated only as needed to persist worker-stream checkpoint **alongside** the existing coordinator cursor.

2. **Single derived read surface** — One mechanical function reads both files under `laneDir` with fixed relative paths (no caller paths), still using `readJournalWindow` per file, same merge rules as (1).

3. **Rejected without evidence** — Blind tail of worker file from offset 0 every poll; symlink/copy worker events into coordinator journal without spec; reading tmux or status projections.

**Worker event types** (minimum): `handoff`, `blocked`, `accept`, `reject` — map to `eventType` / fields the ingest path already understands (`batchId`, `correlationId`, etc.). Validate against existing JSONL shapes used in `spec/basic/statusCommand.spec.ts` and coordinator queue fixtures.

**Do not** widen poll into routing/policy (CA-13 boundary unchanged).

---

## Acceptance criteria

- [ ] **Failing proof captured** before fix: append a valid `reject` (or `handoff`) to **`state/worker-events.jsonl`** on a test lane; `coordinator.poll-triggers` via `LaneTaskRunner` returns **no** matching candidate (or `no-work` through watch) while coordinator journal is empty.
- [ ] **Passing proof after fix:** same fixture returns **≥1 candidate** with expected `eventType` and `batchId`; staged runtime **0.1.3** (or chosen version) on temp or Mediora lane.
- [ ] **`wt watch` integration:** one mechanical tick after a worker append shows poll **not** `no-work` / enqueues per existing `watchTriggerRouting` (extend `foregroundWatchMechanicalCycle.spec.ts` or add `workerJournalPollIntegration.spec.ts`).
- [ ] **Path canonicalization:** `v1.md` and code agree on worker journal path; drift entries above fixed or explicitly marked legacy in docs/knowledge with pointer to v1.
- [ ] **`nvb runtime-nvb:catalog:generate` / `:check`**, **`nvb dist`**, **`scripts/validatePackagedDistribution.mjs`** pass.
- [ ] **Operator upgrade path:** document `wt upgrade --lane=… --to=<new-runtime> --apply` after `npm install -g ./dist`; Mediora `m1-server-platform` upgraded in handoff or operator note.
- [ ] Update **`docs/spec/v1.md` §11.4** — remove or narrow the “worker events do not reach the watcher” bullet for the implemented path; leave dispatch/dequeue deferrals unchanged.
- [ ] Task schemas / catalog aggregates synchronized if poll input or result shape changes.
- [ ] Handoff: strategy, `NIRVANA_API_GAP` if any, pre-handoff self-audit PASS matrix (`docs/spec/implementation/pre-handoff-self-audit.md`).

---

## Evidence to attach

- Before/after `poll-triggers` JSON (redacted paths)
- `WATCH_TICK` line showing non–`no-work` poll after worker append
- Runtime version staged and lane `install.json` runtime pin
- Spec names and pass counts for touched suites
- Note on cursor/checkpoint schema changes

---

## Relationship to sibling work

| Brief | Delivers |
| --- | --- |
| **WATCHTOWER-WATCH-CA13-01** | Calls poll on a schedule |
| **This brief** | Poll **sees** worker journal |
| **Next (not written yet)** | Dispatch / queue consumer (`WATCHER_DISPATCH_DEFERRED`) |

**Implement order:** This brief **before** dispatch automation.

---

## Suggested commit message

```
feat(runtime): poll worker-events journal in coordinator.poll-triggers (0.1.3)
```