# Implementation brief — wire `wt watch` to CA-13 mechanical cycle

**Status:** ✅ Done (`WATCHTOWER-WATCH-CA13-01`, `f3218e6` — `ForegroundWatchMechanicalCycle` on heartbeat)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-CA13-01`  
**Blocks:** Mediora **`wt watch`** as real automation driver (not heartbeat-only)  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-RT-NVB-EXEC-02`** (Problem 3) — `coordinator.poll-triggers` must run via `LaneTaskRunner`; LC-06 watch attachment; CA-13 queue/poller primitives accepted in source.

---

## Problem statement

**Normative:** `docs/spec/v1.md` §11.4 — `wt watch` is the **zero-token event router**: tail durable events, mechanical observations, enqueue bounded cycles, advance cursor after durable handling.

**Shipped (LC-06):** `WatchCommand` → `WatchPreflight` → `WatchAttachment.attach` runs **heartbeats only** and waits for Ctrl-C. Comment in `WatchAttachment.ts` defers CA-13 integration.

**Built but unwired:** `CoordinatorWatchTaskHandler` / `wt:coordinator:poll-triggers`, `triggerIngestFromTask`, `WatcherPoller`, `CoordinatorQueue`, `CursorManager`, `computeReadySet` — used in **specs**, not called from the foreground watch loop.

Operators expect **`wt watch --lane=m1-server-platform`** to drive lane progress. Today it does not.

---

## Pre-flight

**Unix account (mandatory):** Follow [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md). Use `sudo -iu kavan` when `whoami` ≠ `kavan`; hand off with **`kavan:kavan` ownership**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb test && nvb dist && npm install -g ./dist'
```

Read:

1. `AGENTS.md`, `docs/spec/v1.md` §11.4, `docs/spec/coordinator-automation.md` §5–6, §14 (watcher queue)
2. `src/commands/watch/WatchCommand.ts`
3. `src/foundation/task/watch/WatchAttachment.ts`, `WatchHeartbeat.ts`, `WatchPreflight.ts`
4. `src/foundation/lane/coordinator/queue/WatcherPoller.ts`, `laneTaskTriggerIngest.ts`
5. `src/foundation/scheduling/ReadySet.ts`
6. `src/foundation/task/runtime/NirvanaLaneTaskRunner.ts`
7. `docs/spec/implementation/wt-coordinator-automation/work-batches/CA-13-coordinator-queue-cursor-replay-and-watcher-integration.md` (intent; trace **actual** module paths under `src/foundation/lane/coordinator/queue/`)
8. `spec/foundation/coordinatorQueue/watcherPoller.spec.ts`, `watcherCursorIntegration.spec.ts`

**Prerequisite:** Problem 3 brief merged or branch contains working `LaneTaskRunner` + `poll-triggers`.

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | Foreground **`wt watch`** performs a **bounded mechanical tick** on each heartbeat interval (and once at attach): ingest watcher triggers, run **M0** work without models, optionally advance coordinator cursor per CA-13 rules |
| **Out of scope** | D1–D3 decision-agent sessions; operator TUI; Mediora pack changes; fixing `IMPLEMENTATION_PACK_DRIFT` status noise |
| **Ownership** | `src/foundation/task/watch/` (+ thin composition glue in commands if required); inject collaborators — **no** business logic in `src/cli.ts` |

---

## Required behavior (v1 slice for Mediora)

On each watch tick (configurable interval; default may match `WATCH_HEARTBEAT_INTERVAL_SEC` or a dedicated mechanical interval documented in spec):

1. **Preflight context** — Reuse `WatchPreflightResult` (lane, `runtimeRoot`, `indexId`); do not re-run full init.

2. **Poll triggers (NVB)** — Invoke **`LaneTaskRunner`** with action **`coordinator.poll-triggers`** (bounded input per schema). This uses the lane-pinned runtime (**requires Problem 3 fix**).

3. **Application ingest** — Feed poll output into the existing CA-13 path:
   - Either **`triggerIngestFromTask`** + journal scan as designed, and/or
   - **`WatcherPoller.poll`** with real **`m0Sink`** (no silent default — poller requires explicit disposition).

4. **M0 routing (no model)** — For triggers classified M0 / preauthorized:
   - At minimum: **ready-set projection** (`computeReadySet` or existing read service) logged to watcher sink or durable coordinator journal when unique candidate exists.
   - **Stretch (same brief if already supported):** invoke **preauthorized** `effect.dispatchBatch` through the **sole effect executor** when pack + policy uniquely select one ready batch (e.g. `MSP-01` after lane bootstrap). If effect wiring is incomplete, document **`WATCHER_DISPATCH_DEFERRED`** in handoff and still ship poll + queue + cursor.

5. **No model on idle** — Heartbeat, poll, ready-set, and template rendering stay **M0**; do not spawn Codex/Claude/OpenCode from `watch`.

6. **Foreground only** — Still no daemonization; Ctrl-C behavior unchanged.

7. **Failure** — On task/runtime failure, write a **single-line** structured error to the watch sink; do not crash the process without recording; align with `watchCommandSink` patterns.

---

## Wiring sketch (implementer validates in source)

```text
WatchAttachment.attach
  → start heartbeat timer
  → on each tick: ForegroundWatchMechanicalCycle.run(lane, runtimeRoot)
       → LaneTaskRunner.run(coordinator.poll-triggers)
       → WatcherPoller / ingest → queue / cursor / m0Sink
       → (optional) ReadySet + preauthorized dispatch effect
  → on Ctrl-C: stop timers, exit
```

Keep **`WatchAttachment`** thin; put orchestration in a new focused module (e.g. `ForegroundWatchMechanicalCycle.ts`) under `src/foundation/task/watch/`.

---

## Acceptance criteria

- [ ] **Unit/integration specs** prove at least one mechanical tick calls **`coordinator.poll-triggers`** (mock or real runner).
- [ ] **Fixture journal:** with synthetic worker/coordinator events, one watch tick advances **cursor** or enqueues trigger per CA-13 idempotency rules (extend `watcherCursorIntegration.spec.ts` or add `foregroundWatchMechanicalCycle.spec.ts`).
- [ ] **No regression:** LC-06 proofs still pass (preflight, heartbeat file, Ctrl-C, no daemon).
- [ ] **Mediora manual proof** (as `kavan`, after global install + Problem 3 fix):

  ```sh
  sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && wt watch --lane=m1-server-platform'
  ```

  Expect stdout **beyond** “Watching lane…” — e.g. mechanical tick lines, poll ok, ready-set summary, or explicit “no work” — on a **~150s** interval or immediate first tick. Redact paths in report if needed.

- [ ] **`wt status`**: watcher `running` / heartbeat fresh while watch is attached (optional: tmux worker names still absent until dispatch lands).
- [ ] Update **`docs/spec/v1.md` §11.4** implementation note if behavior now matches normative router (mark gap closed or document remaining dispatch deferral).
- [ ] `nvb test` / `nvb dist` green.

---

## Evidence to attach

- Spec names and pass counts
- Short screen transcript or log of `wt watch` (10+ minutes or ≥2 ticks)
- JSON snippet from poll-triggers result in test
- List of **deferred** items (e.g. full `effect.dispatchBatch` to tmux) if not completed

---

## Relationship to sibling brief

| Brief | Delivers |
| --- | --- |
| **WATCHTOWER-RT-NVB-EXEC-02** | NVB tasks actually execute from staged runtime |
| **This brief** | `wt watch` **calls** those tasks and CA-13 ingest on a schedule |

**Implement order:** Problem 3 **first** (or land both on one branch with Problem 3 committed before watch wiring).

---

## Suggested commit message

```
feat(watch): run CA-13 mechanical poll cycle on foreground heartbeat ticks
```