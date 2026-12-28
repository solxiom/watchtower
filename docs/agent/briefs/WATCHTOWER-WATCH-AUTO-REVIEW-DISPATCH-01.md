# Implementation brief — automatic reviewer launch on implementer handoff

**Status:** ✅ Shipped on `main` (mechanical M0; extend with cheap-model gate via `WATCH-LANE-OBSERVER-01`)  
**Repository:** `/home/kavan/Projects/watchtower`  
**Task ID:** `WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01`  
**Blocks:** `wt watch` **must not** stop at implementer handoff while a human runs `launch-reviewer.sh`  
**Depends on:** `WATCHTOWER-WATCHER-DISPATCH-01`, worker-event writer, pack index `reviewBrief`, `wt:tmux:effect` `dispatch-reviewer`  
**Parallel-safe:** Coordinate with `WATCH-LANE-OBSERVER-01` on `ForegroundWatchMechanicalCycle` only

---

## Problem

Operators expect **closed-loop batch flow**: implementer finishes → **reviewer starts quickly** → `accept` on watch → next dispatch. Today handoff enqueues **D1** (no consumer) and review is a **manual** shell script. That is unacceptable for multi-lane MSP operation.

## Shipped behavior (M0)

On every mechanical watch pass **after poll**:

1. Read worker journal for batches whose governing implementer event is **`handoff`** without a later reviewer **`accept`/`reject`**.
2. If `coordinator/watch-auto-review.json` has `"enabled": true` (default **on** when `coordinator/reviewer-routes.json` exists).
3. If no live tmux `${prefix}-review-${batchId}-${osUser}` and this handoff `eventId` not yet launched (see `state/review-auto-launch.json`).
4. Load **`reviewBrief`** from pinned pack index + route from **`reviewer-routes.json`**.
5. Refuse when reviewer `osUser` equals implementer route `osUser`.
6. Launch **`dispatch-reviewer`** through **`effect.dispatchBatch`** / `wt:tmux:effect` (same settle semantics as implementer; **no** new effect journal entry for authorization).
7. Emit **`reviewLaunches`** on `WATCH_TICK`; list sessions on **`wt status`** (`role: reviewer`).

## Operator files (lane-owned)

| File | Purpose |
|------|---------|
| `coordinator/reviewer-routes.json` | Same schema as `worker-routes.json`; per-batch reviewer profile |
| `coordinator/watch-auto-review.json` | `{ "schemaVersion": 1, "enabled": true }` |
| `state/review-auto-launch.json` | Idempotency: last handoff `eventId` launched per batch |

## Session naming (required)

**`${TMUX_PREFIX}-review-${batchId}-${osUser}`** — must match `wt status` discovery.

## Future (not M0)

- Optional **cheap model** gate before launch (handoff + pane evidence) via observer config.
- Per-batch routes in `wt coordinator dispatch routes` for reviewers (today separate JSON).
- D1 dequeue replacement (handoff should not require queue when auto-review handles it).

## Acceptance

- [x] Hermetic: handoff + routes → `reviewLaunches: [{ status: 'launched', … }]`.
- [x] Idempotent: second tick → `WATCH_REVIEW_ALREADY_LAUNCHED` or `WATCH_REVIEW_SESSION_LIVE`.
- [x] `wt status` lists reviewer row; active batch attach prefers reviewer in `handoff` phase.
- [ ] Spec pack for `dispatch-reviewer` in `workerLaunchTask.spec.ts` (follow-up if missing).

Suggested commit message:

```
feat(watch): auto-launch reviewer tmux on implementer handoff (dispatch-reviewer)
```