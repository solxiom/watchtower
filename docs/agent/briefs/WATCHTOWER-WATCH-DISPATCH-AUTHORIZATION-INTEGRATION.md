# Implementation brief — watch-dispatch authorization capsule (`WATCH_DISPATCH_AUTHORIZATION_MISSING`)

**Status:** ✅ Done (`WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-01`, `feat(coordinator): authorize watch-dispatch capsule and worker routes`, runtime **0.1.4** unchanged)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-01`  
**Blocks:** Mediora **`wt watch --lane=m1-server-platform`** spending authority to launch **MSP-01** (dispatch code ships at **0.1.4** but refuses without capsule + routes)  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WATCHER-DISPATCH-01`** (`feat(watch): preauthorized M0 dispatch-batch…`, runtime **0.1.4**); lane mechanical watch + poll (**0.1.3+**)

---

## Problem statement

**Normative:** `docs/spec/coordinator-automation.md` §14.1 — the watcher **never authors** dispatch authority. It spends `coordinator/authorizations/watch-dispatch.json` and reads `coordinator/worker-routes.json`. Both must exist, be owned by the watching account, and satisfy `DurableIndexBuildAuthorizationSource` + `ProposalValidator` when overlaid with live lane facts.

**Shipped today (`019a5e1`):**

- `WatchDispatcher` reads the capsule at `coordinator/authorizations/watch-dispatch.json` (same parser as index-build authorization).
- Mediora tick with unique **MSP-01** → **`WATCH_DISPATCH_AUTHORIZATION_MISSING`**; no journal, no tmux.
- **`docs/spec/v1.md` §11.4** explicitly lists **no `wt` command** that writes the capsule.
- **`worker-routes.json`** has a closed contract (`src/contracts/workerRoutes.ts`, including **`endpointId`**) but **no command** installs or validates it on a lane.

Without this brief, operators cannot move from “ready set names MSP-01” to “paid worker may start.”

---

## Pre-flight

**Unix account (mandatory):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — run as **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb dist && npm install -g ./dist && wt version --json'
```

Confirm dispatch refusal without capsule (Mediora, may stay on **0.1.3** CLI is enough for this check):

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && \
  wt watch --lane=m1-server-platform --json --once 2>/dev/null | head -c 4000'
```

Expect `WATCH_DISPATCH_AUTHORIZATION_MISSING` until this brief lands and an operator runs the new commands.

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/v1.md` §11.4 (dispatch preconditions), §13 worker vocabulary
3. `docs/spec/coordinator-automation.md` §14.1, §17 (lane tree: `authorizations/`, `worker-routes.json`)
4. `docs/spec/v1-contracts.md` — `select-ready-batch` → `dispatch-batch`, origin **`M0-system`**, matrix floor **M0**
5. `src/foundation/index/assembly/IndexBuildAuthorizationSource.ts` (capsule shape, **exactly two** `predecessorAcceptanceRecords`)
6. `src/foundation/lane/coordinator/decisionPredecessor.ts` (independent acceptance validation)
7. `src/foundation/task/watch/dispatch/` (consumer — **do not** teach the watcher to write capsules)
8. `spec/foundation/watchDispatch/`, `spec/foundation/coordinatorMutation/support/mutationFixtures.ts` (`serializeState`, test-only `writeCapsule`)
9. `src/commands/coordinator/CoordinatorCommand.ts` (thin command surface pattern)
10. Pre-handoff: `docs/spec/implementation/pre-handoff-self-audit.md`

**Ecosystem pin:** `1.0.0-alpha`.

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | Public **`wt coordinator`** commands (help + `--json`) that **prepare and write** (1) **`coordinator/authorizations/watch-dispatch.json`** for a named **`--batch=<id>`** and (2) **`coordinator/worker-routes.json`** from operator input or a validated file. Capsule must include a **`select-ready-batch`** proposal requesting **`dispatch-batch`**, **`origin: M0-system`**, **`decisionClass: M0`**, and a complete **`currentState`** including **`predecessorEvidence`**, **`predecessorCurrentState`**, and **two independent `predecessorAcceptanceRecords`** resolved from durable lane bytes (not invented). **`--dry-run`** prints the would-write JSON and validation outcome without mutating the lane. **`--apply`** (or default mutating mode consistent with sibling coordinator commands) writes atomically with safe permissions (**`0644`**, parent dirs **`0755`**), refuses world-writable paths, and never runs from the watcher. Reuse **`ProposalValidator`** + **`overlayLiveState`** semantics so dry-run matches what `WatchDispatcher` will judge post-write. Update normative docs where `v1.md` says no producer exists. |
| **Out of scope** | Watcher/`wt watch` writing capsules; **`accept`** worker-event effects; uncertain-dispatch recovery; D1–D3 dequeue; worker-event writer; changing **`endpointId`** contract (already normative); Mediora product/repos; fixing **`wt upgrade`** auto-stage; launching real paid agents in CI |
| **Ownership** | New focused modules under `src/foundation/lane/coordinator/` (or `src/foundation/task/watch/authorize/` if watch-specific but **not** in `WatchDispatcher`); thin registration in `src/commands/coordinator/`. **No** logic in `src/cli.ts`. |

---

## Technical direction (investigate; spec wins)

1. **Capsule authoring service** — Build `{schemaVersion: 1, proposal, currentState}` so `new DurableIndexBuildAuthorizationSource('coordinator/authorizations/watch-dispatch.json').read(laneDir)` succeeds and `WatchDispatcher.admit` passes for the target batch when live overlay is applied. Derive **`currentState`** from accepted lane readers (projections, pack index, routing policy, envelope binding, batch status) where live sources exist; leave **`endpointState`** / **`routingPolicy.activeEndpointPool`** as attested operator inputs where the lane has no live source (see `watchDispatchState.ts` comments). Resolve **two** acceptance records per `decisionPredecessor.ts` — typically pack-index and projection predecessors (CA-02 / CA-03 class evidence).

2. **Worker routes command** — Closed write path for `worker-routes.json`: `schemaVersion: 1`, `routes[]` each satisfying `isWorkerRoute` (`batchId`, **`endpointId`**, `osUser`, `cliAdapterId`, `model`, `effort`). Refuse duplicate `batchId`, `root` `osUser`, and routes whose **`endpointId`** is not admitted by the capsule being written (when both are prepared in one invocation) or by an existing capsule on **`--routes-only`** updates.

3. **Command UX (proposed names; align with `CoordinatorCommand` help)** — e.g. `wt coordinator dispatch authorize --lane=<slug> --batch=<id> [--routes=<path>] [--dry-run]` and/or split `worker-routes set` if cleaner. Stable reason codes for: missing lane, missing index, stale seal, insufficient acceptance evidence, validator rejection, path permission errors, batch not in ready set (warn vs refuse per spec).

4. **Idempotency** — Re-running **`--apply`** with unchanged inputs should be safe (overwrite same bytes or no-op with clear message). Changing proposal ID / snapshot after a dispatch **`verified`** must not be silently allowed (coordinate with `readDispatchPhase`).

5. **`endpointId`** — Treat as **approved** in §14.1 (`docs/spec/coordinator-automation.md`). Document that operators must align **`endpointId`** with `routingPolicy.activeEndpointPool` and `endpointState` entries in the capsule.

**Rejected:** manual “edit JSON in lane dir” as the only path without a `wt` command; a second capsule parser; watcher-side capsule creation; bypassing `ProposalValidator`.

---

## Acceptance criteria

- [ ] **Spec:** Hermetic lane fixture → `authorize` dry-run → `ProposalValidator` valid; apply → `WatchDispatcher.dispatch` **does not** return `WATCH_DISPATCH_AUTHORIZATION_MISSING` (mock runner).
- [ ] **Spec:** Missing / corrupt / single acceptance record → refused with typed reason before write.
- [ ] **Spec:** `worker-routes.json` round-trip parse via `readWorkerRoute`; invalid route → refuse.
- [ ] **Integration:** Installed package + staged **0.1.4** lane fixture → authorize + routes → one `wt watch` tick reaches **dispatch attempt** (journal `prepared` / `attempted` / `verified` or explicit non-missing refusal).
- [ ] **Mediora manual (operator-assisted):** After global **0.1.4**, lane upgrade, **authorize MSP-01**, and routes for a **non-production** endpoint profile, one `wt watch --once` shows dispatch **past** `WATCH_DISPATCH_AUTHORIZATION_MISSING` (may still refuse later gates — record which). **Do not** require a successful paid launch in this brief.
- [ ] **Normative:** `docs/spec/v1.md` §11.4 documents the new commands; coordinator-automation §14.1 cross-ref.
- [ ] **`nvb dist`** + **`validatePackagedDistribution.mjs`** pass; touched suites green.
- [ ] Handoff: operator commands for Mediora, remaining gaps (uncertain dispatch, accept, queue dequeue), pre-handoff PASS matrix.

**Runtime version:** Prefer **CLI-only** (**0.1.4** unchanged). Bump **0.1.5** only if packaged runtime bytes change.

---

## Evidence to attach

- Dry-run JSON excerpt (redacted)
- Validator result + matrix row (`M0-system` / `dispatch-batch`)
- Before/after Mediora `WATCH_TICK` `dispatch` field
- Paths and modes of written files (`ls -l` on capsule + routes)
- List of gates still blocking full unattended automation

---

## Relationship

| Brief | Delivers |
| --- | --- |
| M0 dispatch (`019a5e1`) | Watcher **spends** capsule |
| **This brief** | Operator **`wt`** **creates** capsule + routes |
| **Future** | Accept effects, uncertain-dispatch recovery, D1–D3 dequeue, worker-event writer |

---

## Suggested commit message

```
feat(coordinator): authorize watch-dispatch capsule and worker routes
```