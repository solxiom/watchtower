# Implementation brief — M0 watcher dispatch (`WATCHER_DISPATCH_DEFERRED`)

**Status:** ✅ Done (`WATCHTOWER-WATCHER-DISPATCH-01`, commit `feat(watch): preauthorized M0 dispatch-batch…`, runtime **0.1.4**)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCHER-DISPATCH-01`  
**Blocks:** Mediora **`wt watch`** actually **launching** a ready implementer/reviewer session (not only logging MSP-01)  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WORKER-JOURNAL-POLL-01`** (worker + coordinator poll, runtime **≥ 0.1.3**); **`WATCHTOWER-WATCH-CA13-01`** (mechanical watch loop); lane NVB execution (Problem 3)

---

## Problem statement

**Normative:** `docs/spec/coordinator-automation.md` §14 — the watcher handles **M0 observations and preauthorized effects**; when the ready set has **one** preauthorized candidate, **dispatch may run without a model** (§3 routing table: “Accepted batch exposes one preauthorized next candidate → M0”).

**Shipped today (`f3218e6` + worker poll):**

- `ForegroundWatchMechanicalCycle` polls, ingests, projects ready-set, logs `WATCH_TICK`.
- It **never** calls `EffectExecutor` or `effect.dispatchBatch` (`wt:tmux:effect`).
- Every tick with a unique ready batch sets **`deferred: ["WATCHER_DISPATCH_DEFERRED"]`**.
- **`proposalMatrix`** allows `select-ready-batch` → `dispatch-batch` only from origins **`coordinator-D1`** or **`operator`** — not from the mechanical watcher.
- **`accept`** worker events remain **unhandled** in `m0Sink` (`handled: false` via routing), which **holds the worker cursor** until accept can be applied or explicitly advanced per policy.

Operators running **`wt watch --lane=m1-server-platform`** see **MSP-01** in JSON but **no tmux dispatch**.

---

## Pre-flight

**Unix account (mandatory):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — run as **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb dist && npm install -g ./dist && wt version --json'
```

Confirm lane on **0.1.3** and poll works:

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && \
  node ~/Projects/watchtower/spec/integration/support/stagedLaneTaskProbe.mjs "$(npm root -g)/watchtower" \
  "$PWD/.watchtower/lanes/m1-server-platform" coordinator.poll-triggers runtime.smoke'
```

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/v1.md` §11.4 (`WATCHER_DISPATCH_DEFERRED` bullet), §13 worker vocabulary
3. `docs/spec/coordinator-automation.md` §3, §12–§14, §21 (single effect authority)
4. `src/foundation/task/watch/ForegroundWatchMechanicalCycle.ts`, `watchMechanicalContracts.ts`, `watchTriggerRouting.ts`
5. `src/foundation/effect/EffectExecutor.ts`, `effectPlanner.ts`, `TmuxEffect.ts`, `effectActionRegistry.ts`
6. `src/foundation/proposal/proposalMatrix.ts`, `ProposalValidator.ts`, `proposalPreconditions.ts`
7. `runtime-nvb` tmux leaf + `effect.dispatchBatch` / `wt:tmux:effect` catalog entry
8. `spec/foundation/effect/TmuxEffect.spec.ts`, `foregroundWatchMechanicalCycle.spec.ts`
9. Pre-handoff: `docs/spec/implementation/pre-handoff-self-audit.md`

**Ecosystem pin:** `1.0.0-alpha`.

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | When `wt watch` mechanical tick finds **`readySet.classification === "unique"`** and pack/policy satisfy **preauthorized M0 dispatch** rules, invoke **`effect.dispatchBatch`** through the **sole `EffectExecutor`** with correct lane lock, idempotency, journaling, and NVB tmux leaf. Clear **`WATCHER_DISPATCH_DEFERRED`** for that path when dispatch succeeds or legitimately skips with a recorded reason. Define the **permitted proposal origin** (matrix + v1-contracts) for watcher-originated preauthorized dispatch — normative docs updated in same change. **Stretch (same brief if small):** audited **leaf script** (or `wt` subcommand) to append **`$defs.durableEvent`** lines to **`state/worker-events.jsonl`** per v1 §13, shipped under `runtime-nvb/leaves/` or documented bin — guides reference it but package does not ship it today. |
| **Out of scope** | Full **D1–D3** dequeue, decision-endpoint invoke (OpenCode/Codex cycles), operator TUI, Mediora MSP product code, fixing **`wt upgrade`** missing auto-stage (note in handoff only), heartbeat 60s vs 150s status, changing **correlationId dedup** semantics, editing locked knowledge import bytes |
| **Ownership** | `src/foundation/task/watch/` orchestration glue; call **`EffectExecutor`** — do not bypass journaling. Proposal matrix / contracts / v1-contracts for new origin. Effect + tmux only if required for watch integration. **No** logic in `src/cli.ts`. |

---

## Technical direction (investigate; spec wins)

1. **Preauthorized M0 dispatch (required)** — After ready-set projection in `ForegroundWatchMechanicalCycle` (or a focused sibling module under `task/watch/`), build a **closed** `DecisionProposal` + `ValidationContext` that satisfies `ProposalValidator` for **unique** ready batch → `dispatch-batch`, with origin explicitly allowed for **mechanical watcher** (extend `proposalMatrix` and `docs/spec/v1-contracts.md` — do not silently bypass validator).

2. **Idempotency** — One dispatch per batch/cycle per policy; retries must not spawn duplicate tmux sessions (use existing effect replay / idempotency keys; prove in spec).

3. **`accept` / worker cursor** — When dispatch is still deferred for other reasons but **accept** can be M0-observed per routing, document behavior; if spec requires accept to trigger **git/effect** tasks, either wire minimal preauthorized path or document remaining deferral and **do not** advance cursor past accept without durable handling.

4. **Unevaluated ready-set gates** — Where evidence sources exist in foundation (drift, claims, routes), either evaluate before dispatch or **fail closed** (no dispatch) with explicit `WATCH_TICK` reason; do not invent fake “all clear”.

5. **Worker event writer (stretch)** — Shell leaf: validate args, append one JSON line under lock to `state/worker-events.jsonl`, sequences monotonic; chmod preserved in dist manifest.

**Rejected:** spawning tmux directly from watch without `EffectExecutor`; editing `proposalMatrix` without contract/doc sync.

---

## Acceptance criteria

- [ ] **Spec:** unique ready-set fixture → mechanical cycle calls **`EffectExecutor.apply`** (mock) or tmux leaf (hermetic) with `dispatch-batch`; `deferred` does **not** include `WATCHER_DISPATCH_DEFERRED` when dispatch runs.
- [ ] **Spec:** ambiguous/zero ready-set → still **no** dispatch; deferral unchanged.
- [ ] **Integration:** lane fixture with unique MSP-01 (or test batch) → one watch tick attempts dispatch; journal shows effect phases (or dry-run plan API if used).
- [ ] **Mediora manual (best effort):** `wt watch --lane=m1-server-platform` — when lane policy allows unique MSP-01, observe **dispatch attempt** in `WATCH_TICK` and/or effect journal (redact secrets); if lane lacks worker journal file, document that worker writer stretch is required for verdict-driven automation.
- [ ] **Normative:** `docs/spec/v1.md` §11.4 narrows `WATCHER_DISPATCH_DEFERRED`; `v1-contracts.md` / coordinator-automation cross-refs if origin added.
- [ ] **`nvb dist`** + **`validatePackagedDistribution.mjs`** pass; touched suites green.
- [ ] Handoff: remaining gaps (D1–D3 dequeue, accept effects, queue consumer), pre-handoff PASS matrix.

**Runtime version:** CLI-only changes may ship without runtime bump; if **`wt:tmux:effect`** handler, leaf script, or profile bytes change, bump **0.1.4** + lane upgrade instructions.

---

## Evidence to attach

- `WATCH_TICK` before/after (dispatch field or deferred cleared)
- Effect journal excerpt (redacted)
- Proposal origin + matrix row
- Mediora transcript snippet
- List of still-deferred items for **next** brief (decision cycles)

---

## Relationship

| Brief | Delivers |
| --- | --- |
| Worker journal poll | Watcher **sees** worker events |
| **This brief** | Watcher **starts** unique ready batch (M0) |
| **Future** | Dequeue D1–D3, endpoints, accept/git effects |

---

## Suggested commit message

```
feat(watch): preauthorized M0 dispatch-batch from mechanical ready-set
```