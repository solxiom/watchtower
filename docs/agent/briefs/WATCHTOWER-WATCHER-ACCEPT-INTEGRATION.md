# Implementation brief — M0 `accept` on the mechanical watch path

**Status:** ✅ Shipped on `main` (`b84141d`) — review pending  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCHER-ACCEPT-01`  
**Blocks:** `wt watch` **advancing past reviewer `accept`** so **accepted batches unlock the ready-set** and the worker **cursor** does not stall forever  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WORKER-EVENT-WRITER-01`** (`c8f8181`, runtime **0.1.5**); **`WATCHTOWER-WATCHER-DISPATCH-01`**; poll + mechanical cycle (**≥ 0.1.3**)

---

## Problem statement

**Normative:** `docs/spec/v1-contracts.md` §4 (`review-accept-v1`) and §5 — a durable reviewer **`accept`** worker event maps to **`record-acceptance`** (lane-local) and then **`publish-commits`** (Git). It is **M0** when the commit set is complete and valid. It is **not** a `DecisionProposal`; the watcher must apply effects through **`EffectExecutor`** / **`GitAcceptanceAdapter`** (CA-12), not observe-only routing.

**Shipped today (`c8f8181`):**

- Workers can append **`accept`** to **`state/worker-events.jsonl`** (`wt worker event append`, leaf, launch footer).
- Poll surfaces **`accept`** as a trigger candidate; **`routeWatchEvent`** sets **`observed: false`** for **`accept`** (`watchTriggerRouting.ts`).
- **`m0Sink`** returns **`handled: false`** → event stays in **`m0UnhandledEventIds`** → **`WATCHER_DISPATCH_DEFERRED`** on every tick (`ForegroundWatchMechanicalCycle.ts`).
- **`verifiedAcceptedTargets`** only counts effect journal **`record-acceptance`** with **`verified`** (`watchJournalReaders.ts`); manual worker **`accept`** alone does **not** mark a batch accepted.
- Ready-set / dispatch still treat a **dispatched, not-yet-accepted** batch as blocking ambiguity for the **next** candidate (dispatch-01 gap).

Operators cannot close **implementer → reviewer accept → next batch ready** on **`wt watch`** alone.

---

## Pre-flight

**Unix account (mandatory):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — run as **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb dist && npm install -g ./dist && wt version --json'
```

Confirm worker append + poll path on a fixture lane (**runtime ≥ 0.1.5** after writer):

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb test --spec=workerEventWriter && nvb test --spec=foregroundWatchMechanicalCycle'
```

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/v1.md` §11.4, §13 (`accept` + `commits` map)
3. `docs/spec/v1-contracts.md` §4 `review-accept-v1`, §5 (`record-acceptance`, `publish-commits`), §10 reviewer ownership
4. `docs/spec/coordinator-automation.md` §14 (watcher steps; cursor advance only after durable handling)
5. `src/foundation/task/watch/watchTriggerRouting.ts`, `ForegroundWatchMechanicalCycle.ts`, `watchMechanicalContracts.ts`
6. `src/foundation/gitAcceptance/GitAcceptance.ts`, `gitAcceptancePublication.ts`, `gitAcceptanceOwnership.ts`
7. `src/foundation/effect/EffectExecutor.ts` (sole authority — reuse, do not bypass)
8. `spec/foundation/gitAcceptance/GitAcceptance.spec.ts`, `spec/e2e/multi-repo.spec.ts` (accept effect shape)
9. `spec/foundation/foregroundWatchMechanicalCycle.spec.ts` (worker ingest between ticks)
10. Pre-handoff: `docs/spec/implementation/pre-handoff-self-audit.md`

**Ecosystem pin:** `1.0.0-alpha`.

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | When the mechanical pass polls a reviewer **`accept`** worker event, **resolve the durable event** (by `eventId` / sequence — investigate poll candidate ↔ journal linkage), validate **reviewer-session ownership** and **commit-set** rules, run **`record-acceptance`** through the existing **effect + git acceptance** stack, then **`publish-commits`** when validation passes (same pass or documented two-step within one tick). Mark the trigger **handled** so **`m0UnhandledEventIds`** does not force **`WATCHER_DISPATCH_DEFERRED`** for that reason. After **`verified`** `record-acceptance`, **ready-set** treats the batch as **accepted** and a **dispatched-but-now-accepted** batch no longer blocks a **different** unique ready candidate. Update **`WATCH_TICK`** / deferral vocabulary in docs if you split accept vs dispatch deferral. Normative cross-refs in **`v1.md` §11.4. |
| **Out of scope** | **Uncertain-dispatch recovery** (next brief); D1–D3 dequeue; new authorization capsule for accept (use worker event + CA-12 validation unless spec demands a capsule — document choice); Mediora product code; **handoff** / **reject** / **blocked** judgment cycles (remain queued / deferred per routing); changing worker-event writer |
| **Ownership** | `src/foundation/task/watch/` accept orchestration (focused module); wire **`GitAcceptanceAdapter`**; thin changes to **`ForegroundWatchMechanicalCycle`** / **`m0Sink`** only as glue; **no** logic in `src/cli.ts` |

---

## Technical direction (investigate; spec wins)

1. **M0 accept handling (required)** — Replace observe-only behavior for **`accept`** in the mechanical poll path: either extend **`m0Sink`** to invoke an **`WatchAcceptApplier`** (name freely) or handle **`accept`** in a dedicated pre/post poll stage that still respects **one effect authority** and lane lock ordering. **Fail closed** on ownership mismatch, invalid commits, missing journal line, or partial tail.

2. **`record-acceptance` first** — Prove **`verifiedAcceptedTargets(laneDir)`** includes the batch after one successful watch tick (spec + integration).

3. **`publish-commits`** — Per §5, run after validated commit set; partial push → durable **`publication-partial`** / recovery semantics per CA-12 (do not silently skip). Hermetic specs use existing git test doubles; no live network in required proofs.

4. **Cursor / deferral** — After durable handling, poll report must show **`accept`** not in **`m0UnhandledEventIds`**; **`deferred`** must not include **`WATCHER_DISPATCH_DEFERRED`** solely because of a handled **`accept`** (dispatch may still defer for other reasons).

5. **Ready-set** — Extend projection or documented overlay so **`unique`** can name **batch B** when **batch A** is **dispatched** and later **accepted**, without treating A as a second ready candidate. Align with **`watchDispatchState.liveBatches`**.

6. **Idempotency** — Re-poll same **`accept`** event → replay safe outcome, no duplicate **`record-acceptance`** journal entries.

**Rejected:** advancing worker cursor without effect **`verified`**; treating worker JSON as accepted without **`record-acceptance`**; bypassing **`GitAcceptanceAdapter`**; spawning git/tmux outside catalog tasks.

---

## Acceptance criteria

- [ ] **Spec:** Lane fixture with reviewer **`accept`** in worker journal → one mechanical cycle → effect journal contains **`record-acceptance`** **`verified`** for target batch; **`verifiedAcceptedTargets`** contains batch id.
- [ ] **Spec:** Same fixture → **`m0UnhandledEventIds`** empty for that accept; **`deferred`** does not list dispatch deferral only due to accept.
- [ ] **Spec:** Dispatched batch A + **`accept`** for A + ready batch B → ready-set **`unique`** names **B** (or documented **`none`** with explicit reason — not silent ambiguity).
- [ ] **Spec:** Invalid ownership / malformed **`commits`** → refuse with stable reason; **no** journal verify; cursor policy per spec (held vs advanced with failure — document).
- [ ] **Integration:** Installed package, staged **0.1.5**, append **`accept`** via **`wt worker event append`** → **`wt watch --once`** ingests and records acceptance (mock git push if needed).
- [ ] **Normative:** `docs/spec/v1.md` §11.4 documents accept-on-watch; `coordinator-automation.md` §14 cross-ref if needed.
- [ ] **`nvb dist`** + **`validatePackagedDistribution.mjs`** pass; touched suites green.
- [ ] Handoff: **`WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01`** readiness, pre-handoff PASS matrix.

**Runtime version:** Prefer **foundation/CLI-only** on **0.1.5**. Bump **0.1.6** only if packaged poll task, profile, or git/tmux catalog bytes change.

---

## Evidence to attach

- Worker **`accept`** line (redacted)
- **`WATCH_TICK`** poll `held` / `observed` fields before vs after
- Effect journal excerpt (`record-acceptance`, optionally `publish-commits`)
- Ready-set classification before vs after accept
- Deferral list on tick

---

## Relationship

| Brief | Delivers |
| --- | --- |
| Worker writer | **`accept`** events exist |
| Dispatch + authorize | **Start** batch |
| **This brief** | **Finish** batch in watchers eyes + unlock ready-set |
| **Next** | Uncertain-dispatch recovery |

---

## Suggested commit message

```
feat(watch): apply M0 record-acceptance from reviewer accept worker events
```