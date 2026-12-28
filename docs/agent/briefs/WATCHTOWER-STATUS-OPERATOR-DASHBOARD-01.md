# Brief: `wt status` operator dashboard — progress, active batch, managed workers

**Task ID:** `WATCHTOWER-STATUS-DASHBOARD-01`  
**Status:** ❌ Not started  
**Priority:** High for Mediora multi-lane operation  
**Parallel-safe:** Yes — `StatusProjection`, presentation layer, schema; coordinate file touch with accept-on-watch if both edit watch/status paths

**Supersedes / absorbs:** [WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md](WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md) (§ Managed workers below)

## Problem

Operators run `wt status` expecting a **single glance** at lane health. Today:

| Area | Spec / expectation (`v1.md` §11.3) | Shipped |
| --- | --- | --- |
| Human output | Operator-facing health and progress | **`renderHuman` → `TerminalView.json()`** — pretty-printed JSON blob (`ResultRenderer.ts`) |
| `batchProgress` | accepted/total when derivable | **`{ accepted: null, total: null }` hardcoded** (`StatusProjection.ts`) |
| Active batch | lifecycle + state | **`activeBatch` from lane state file only** — no phase (dispatched / handoff / review) |
| Coordinator slice | queue, holds, sessions | **`coordinator: { status: 'unavailable' }`** |
| Worker tmux | qualified session list | **Legacy `{prefix}-{slug}-implementer|reviewer`** — not `{prefix}-batch-{id}` |
| Overall % | — | **Not computed** |

RM-12 (read-model pack) is still **pending**; partial status shipped without the **presentation** and **pack-index-derived progress** operators need.

## Goal

**`wt status`** (default human, `--json` for automation) becomes the **operator dashboard** for one lane:

1. **Pack progress** — overall bar + percentage (accepted batches / total batches in sealed pack index).
2. **Active batch** — id, title (from index), **phase**, and sub-progress where deterministic.
3. **Managed workers** — tmux sessions this lane dispatched (`{prefix}-batch-*`), present/absent, attach target.
4. **Lane vitals** — health, watcher, conflicts, runtime, warnings (existing fields, better grouped).
5. **No mutation** — read-only; use `@nirvana/base` `pretty.output.*` / `TerminalView` (no ad-hoc box renderers).

Optional later: `wt status --tui` shares doctor/TUI providers (CA-31); **out of scope** for this brief unless trivial reuse exists.

## Data sources (read-only, priority order)

1. **Sealed pack index** (`coordinator/index/` …) — batch ids, titles, dependency graph, index-recorded **batch status** (`pending` / `accepted` / … per `LaneBatchState`).
2. **Effect journal** — `dispatch-batch`, `record-acceptance`, `publish-commits` phases per batch.
3. **`state/worker-events.jsonl`** — latest handoff / accept / reject / blocked per batch; session names.
4. **Lane state** — `lane_status`, `active_batch`.
5. **Tmux observation** — `list-sessions` filtered by `TMUX_PREFIX` + `workerRoutes` batch session naming.
6. **Ready-set projection** (read-only call or shared calculator) — `ready`, `blocked`, `inFlight` for “what’s next” line.

If index missing or corrupt, progress block reports **`unavailable`** with warning — never guess from markdown tracker alone.

## JSON extensions (`LaneStatusV1`, additive)

```json
"batchProgress": {
  "accepted": 2,
  "total": 8,
  "percent": 25,
  "derivation": "pack-index"
},
"activeBatch": {
  "batchId": "MSP-03",
  "title": "Health policy (public liveness)",
  "phase": "dispatched",
  "session": "msp-batch-MSP-03",
  "workerPresent": true,
  "sinceEventId": "…",
  "readyNext": ["MSP-04"]
},
"batchWorkers": [ … ],
"batches": [
  { "batchId": "MSP-01", "title": "…", "status": "accepted", "phase": "accepted" },
  { "batchId": "MSP-02", "title": "…", "status": "accepted", "phase": "accepted" },
  { "batchId": "MSP-03", "title": "…", "status": "pending", "phase": "dispatched" }
]
```

**Phase** (closed enum, model-free derivation rules documented in spec snippet):

| Phase | Meaning |
| --- | --- |
| `pending` | Not dispatched; deps satisfied → may appear in `readyNext` |
| `ready` | In ready-set, not yet dispatched |
| `dispatched` | `dispatch-batch` verified, batch not accepted |
| `handoff` | Implementer `handoff` event, no reviewer accept yet |
| `review` | Reviewer activity inferred (e.g. session / reject / blocked) without accept |
| `accepted` | `record-acceptance` verified for batch |
| `blocked` | Latest worker event `blocked` for batch |

**Percent:** `round(100 * accepted / total)`; `total` = pack batch count from index; `accepted` = batches with verified acceptance in effect journal (same authority as ready-set).

Keep legacy `workerSessions.implementer|reviewer` for one release with deprecation note in help, or map implementer `present` = any `batchWorkers` with `present: true`.

## Human presentation (`statusPresenter.ts` or `presentation/status/`)

Dedicated path when `command === 'status'` && !`--json`:

```
┌─ m1-server-platform ─ mediora-m1-walking-skeleton ─────────────────┐
│ health: attention   watcher: running   runtime: 0.1.5               │
│ Pack progress  [████████░░░░░░░░░░░░░░░░░░░░░░░░]  25%  (2/8)     │
└────────────────────────────────────────────────────────────────────┘

Active batch  MSP-03  Health policy (public liveness)
  phase: dispatched   tmux: msp-batch-MSP-03  (alive)
  attach: tmux attach -t msp-batch-MSP-03

Managed workers
  BATCH      SESSION              PRESENT  PHASE
  MSP-03     msp-batch-MSP-03     yes      dispatched

Ready next (unique): —
Warnings: WATCHER_STALE …

Repositories: mediora @ …/mediora-m1-server  branch m1/server-platform
```

Use `TerminalView` / `pretty.output.progressBar`, `infoBox`, `table` per Watchtower engineering standard and AGENTS.md rule 10.

**`--verbose`:** append existing `diagnostics` JSON block below the dashboard (or second panel).

## Acceptance

- [ ] Pack index fixture with 8 batches, 2 accepted → `batchProgress.percent === 25`, human bar matches.
- [ ] After integration dispatch, `activeBatch.phase === 'dispatched'`, `batchWorkers[0].present === true`.
- [ ] Handoff event without accept → `phase === 'handoff'`.
- [ ] Verified accept → batch row `accepted`, percent increments.
- [ ] Human output is **not** raw full JSON by default; `--json` unchanged envelope shape with new fields.
- [ ] Schema + contract tests; help text updated.
- [ ] Read-only hash proof (status still writes nothing).

## Out of scope

- Full `v1.md` §11.3 coordinator session summaries (follow CA-31 / later brief).
- `wt doctor --tui` / fullscreen lane picker.
- Cross-lane aggregate (`wt status --all`) — separate brief.
- Editing tracker markdown from status.

## Depends on

- Pack index activation on lane (LC-09+).
- M0 dispatch + worker journal (shipped).
- Accept-on-watch (**in flight**) — align `accepted` counts with same effect journal rules.

## Files (expected touch)

- `src/foundation/status/StatusProjection.ts` — wire index + journals + ready-set snapshot
- `src/foundation/status/` — new small projectors: `StatusBatchRollup.ts`, `StatusActiveBatch.ts`
- `src/foundation/presentation/statusPresenter.ts` — human dashboard
- `src/commands/shared/readCommandPresenter.ts` or `StatusCommand.ts` — route status to dashboard renderer
- `docs/spec/schemas/v1/status.schema.json`, `src/contracts/statusModels.ts`
- `spec/basic/statusCommand.spec.ts`, presentation specs

Suggested commit message:

```
feat(status): operator dashboard with pack progress and active batch phase
```