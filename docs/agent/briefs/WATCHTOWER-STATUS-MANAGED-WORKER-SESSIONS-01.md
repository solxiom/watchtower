# Brief: `wt status` lists managed per-batch worker tmux sessions

**Status:** ❌ Not started — **implement as part of** [WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md](WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md) (§ Managed workers + JSON `batchWorkers`)  
**Priority:** High for multi-lane / multi-pack machines (Mediora M1)  
**Parallel-safe:** Yes — status projection + schema + specs; disjoint from accept-on-watch if paths differ

## Problem

M0 dispatch creates detached tmux sessions named **`<TMUX_PREFIX>-batch-<batchId>`** (see `watchDispatchLaunch.ts`, coordinator-automation §14.1).

`wt status --json` still exposes only legacy **`workerSessions.implementer` / `.reviewer`** names **`{prefix}-{laneSlug}-implementer`** and **`…-reviewer`** (`StatusLiveObserver.sessionNames`). Those names are **not** what dispatch uses.

Operators with several lanes cannot see what Watchtower actually launched without raw `tmux list-sessions` (and correct Unix user per `worker-routes.json` `osUser`).

Normative direction already exists: operator-session gaps resolution item **#13** — qualified `workerSessions` / operator session output (`docs/spec/discussions/operator-session-gaps.md`).

## Goal

For one selected lane, **`wt status`** (human + `--json`) reports a **bounded, authoritative list** of worker tmux sessions this lane owns, suitable for attach decisions.

## Proposed JSON shape (extend `LaneStatusV1`, schema version unchanged if additive)

Add under `workerSessions` (or sibling `managedWorkers` if schema migration is easier):

```json
"batchWorkers": [
  {
    "batchId": "MSP-01",
    "session": "msp-batch-MSP-01",
    "role": "implementer",
    "present": true,
    "dispatchPhase": "verified",
    "osUser": "kavan"
  }
]
```

Rules:

1. **Discover sessions** — filter `tmux list-sessions` names matching `^${escapeRegex(tmuxPrefix)}-batch-` + valid batch id charset (`workerRoutes.ts`).
2. **Enrich from durable state** — effect journal `dispatch-batch` per `batchId` (attempted / verified / uncertain); optional merge with latest worker journal `session` field for that batch.
3. **In-flight without tmux** — include batch with `present: false` and `dispatchPhase: "uncertain"` when journal says launched but session absent (attention warning already implied).
4. **Reviewer** — do not invent reviewer tmux names; optional entries when worker journal shows active `reviewer` session id not equal to implementer dispatch session (future: reviewer dispatch route).
5. **Multi-account** — document limitation in status warning when routes use `osUser` ≠ watching user: `TMUX_OBSERVATION_PARTIAL` + list only sessions visible to the status process unless a documented `sudo` observation path exists (v1 may stay single-user observation with clear warning).
6. **Cross-lane** — unchanged: one lane per `wt status`; `wt list` + `--lane=` for many packs.

Keep legacy `implementer` / `reviewer` slots until a deprecation note in release notes, or repurpose as “long-lived worker template (unused for M0 dispatch)” with `present: false` and pointer in message.

## Acceptance

- Hermetic spec: fake tmux list + journal fixtures → status JSON includes `batchWorkers` with correct `present` / `batchId`.
- Integration: after `watchDispatchExecution`-style dispatch, `wt status --json` shows `msp-batch-*` with `present: true`.
- Schema + `statusCommand.spec.ts` updated; help text one line.
- `docs/operator-quick-start.md` — attach workflow references status, not only raw tmux.

## Out of scope

- Attaching from `wt` (`wt tmux attach`) — tmux remains the attach primitive in v1.
- Listing **all** lanes’ sessions in one command (separate brief: `wt status --all` or `wt list --sessions`).
- Coordinator operator-session tmux enumeration (CA-31 doctor provider overlap — coordinate, do not duplicate).

## Depends on

- M0 dispatch (**done**, 0.1.4+).
- Accept-on-watch (**in flight**) — no hard dependency; avoid conflicting edits in `StatusProjection.ts`.

Suggested commit message when done:

```
feat(status): list per-batch dispatched tmux sessions on wt status
```