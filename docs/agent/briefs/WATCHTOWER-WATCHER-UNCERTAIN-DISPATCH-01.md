# Implementation brief — uncertain `dispatch-batch` recovery on watch

**Status:** Ready for implementer  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01`  
**Blocks:** `wt watch` **not stuck forever** when tmux launch journals **`uncertain`** or dispatch is **`refused`** with a recoverable operator path  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WATCHER-DISPATCH-01`**; **`WATCHTOWER-WATCHER-ACCEPT-01`** merged on `main`  
**Parallel-safe:** **No** with accept work; **Yes** with **`WATCHTOWER-STATUS-DASHBOARD-01`** (disjoint paths)

---

## Problem statement

**Normative:** `coordinator-automation.md` §14.1 — a launch that is **unproven** journals **`uncertain`**; that batch must **not** be silently re-dispatched until policy resolves the effect journal. Operators today get **`WATCHER_DISPATCH_DEFERRED`** every tick with little guidance on **recovery** (tmux dead, duplicate session, `sudo` failure, Ctrl-C during settle).

**Shipped today:**

- `WatchDispatcher` returns `uncertain` for unresolved prior `dispatch-batch` (`WATCH_DISPATCH_UNRESOLVED`).
- `watchDispatchContracts.ts` treats `uncertain`/`refused` as blocking unique ready dispatch.
- No bounded **M0** recovery path documented or automated (operator must manually fix journals/tmux).

---

## Pre-flight

**Unix account:** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build'
```

Read:

1. `src/foundation/task/watch/dispatch/WatchDispatcher.ts`, `watchDispatchState.ts`, `watchDispatchContracts.ts`
2. `src/foundation/effect/EffectExecutor.ts`, effect journal replay for `dispatch-batch`
3. `runtime-nvb/handlers/tmux/workerLaunchTask.ts` (settle / uncertain outcomes)
4. `docs/spec/coordinator-automation.md` §14.1, §12 recovery
5. `spec/integration/watchDispatchExecution.spec.ts`, `spec/foundation/watchDispatch/`

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | Bounded **read-model + watch-tick behavior** when prior `dispatch-batch` is `attempted` without `verified` or is `uncertain`: surface **named deferral reasons** on `WATCH_TICK`; define and implement **one** closed M0 recovery (e.g. operator preauthorized **re-dispatch** only after journal marks failure, or **session-absent → not-applied** path that allows retry with new idempotency key — **document choice in v1-contracts**). Update **`WATCHER_DISPATCH_DEFERRED`** messaging so operators know **tmux attach / fix route / clear session** steps. Hermetic specs for: uncertain → blocked dispatch; recovery → single retry; no duplicate tmux. |
| **Out of scope** | D1–D3 coordinator cycles; Mediora product; `wt status` dashboard; changing accept-on-watch; new CLI beyond existing coordinator/watch surface unless tiny `wt watch` tick JSON only |
| **Ownership** | `src/foundation/task/watch/dispatch/` + minimal contract/doc updates; **no** `src/cli.ts` blobs |

---

## Acceptance criteria

- [ ] Spec: uncertain dispatch blocks second launch; recovery path yields **one** verified dispatch or stable **refused** with reason.
- [ ] Spec: `WATCH_TICK` `dispatch` / `deferred` fields document recovery state (no silent `WATCHER_DISPATCH_DEFERRED` only).
- [ ] Normative: `v1.md` §11.4 + `coordinator-automation.md` §14.1 recovery paragraph.
- [ ] `nvb build` + touched suites green; `nvb dist` if runtime catalog bytes change (bump **0.1.6** only if needed).
- [x] Handoff: Mediora gate (G0) checklist + operator note in `docs/operator-quick-start.md`.

---

## Suggested commit message

```
feat(watch): recover uncertain dispatch-batch with bounded M0 retry
```