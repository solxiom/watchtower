# Implementation brief — `wt watch` lane observer (advisory smoke + optional cheap model)

**Status:** ✅ Done on `main` (2026-12-29; observer + specs; `TmuxPaneReader` under `runtime/tmuxPane/`)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-LANE-OBSERVER-01`  
**Blocks:** Operators **not blind** when mechanical watch reports `dispatched` but the worker pane shows launch failure (bad route model, unsupported model, empty/broken session) — scales to **many parallel `wt watch` lanes** without a human attaching tmux first  
**Prepared:** 2026-12-28  
**Depends on:** `WATCHTOWER-WATCH-CA13-01` (`ForegroundWatchMechanicalCycle`), `WATCHTOWER-WATCHER-DISPATCH-01`, worker routes + `workerLaunchCommand.ts` on `main` (~`0.1.5`)  
**Parallel-safe:** **Yes** with dashboard-only work; **coordinate** if both touch `ForegroundWatchMechanicalCycle.ts` or `WATCH_TICK` schema in the same release

---

## Problem statement (incident: Mediora MSP-01)

**Mechanical truth:** `wt watch` marks `dispatch: dispatched` when a preauthorized `dispatch-batch` effect settles and the expected tmux session **exists** for the watching Unix account. It does **not** parse the worker pane for product errors.

**Operator truth:** `coordinator/worker-routes.json` shipped a routing template placeholder (`"model": "configured-model"`). Codex + account rejected it; the worker UI sat at “pick a model” until a human attached and fixed the route. Watch kept heartbeating `dispatched`.

**Required product fix:** Add an **optional, advisory observation stage** inside the **`wt watch` attachment** (not a separate unsupervised sidecar) that:

1. Runs **deterministic rules** first (zero model, zero authority).
2. May run a **configured cheap model** on a **bounded evidence bundle** when rules or policy say “escalate to read.”
3. Emits structured **`WATCH_OBSERVE {json}`** on stdout and appends **`reports/watch-observe.jsonl`** (lane-relative).
4. Surfaces **attention** for operator / coordinator / smarter agent — **without** changing poll, ready-set, dispatch, or accept authority unless a future brief explicitly allows it.

**Normative boundary:** [v1.md §11.4](spec/v1.md) — the watcher **must not** use a model for mechanical coordination **authority**. This brief adds an **explicit exception lane**: observation is **non-authoritative**; it **must not** advance cursors, authorize dispatch, record acceptance, or kill sessions by default.

---

## Pre-flight

**Unix account:** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build'
```

Read (in order):

1. `docs/spec/v1.md` §11.4 (whole subsection through authorizing dispatch)
2. `docs/spec/coordinator-automation.md` §14.1 (launch settle / uncertain — observer **complements**, does not replace)
3. `src/foundation/task/watch/ForegroundWatchMechanicalCycle.ts` — attach + heartbeat orchestration
4. `src/foundation/task/watch/watchMechanicalContracts.ts` — `WATCH_TICK` shape
5. `runtime-nvb/handlers/tmux/workerLaunchCommand.ts` + `workerLaunchTask.ts` — what actually runs in tmux
6. `docs/agent/watchtower/` worker-routes examples (placeholders vs real slugs)
7. Reference pattern (different product): Nirvana `.cursor/skills/lane-advisor/SKILL.md` — **typed recommendations, no state mutation** (do not import ILC code into Watchtower)

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | **Config** (lane `lane.config.env` and/or `coordinator/observer.config.json` — pick one documented owner; prefer lane env for v1 if simpler): enable flag, cheap-model id + effort, observe interval (e.g. every N heartbeats), post-dispatch delay, max pane tail bytes. **Hooks:** (A) once at watch **attach** (baseline inventory); (B) **soon after** mechanical `dispatched` for a batch (launch smoke, bounded wait/retry); (C) every **N** heartbeats while `readySet.inFlight` non-empty or active batch worker session expected. **Layer 1 — required:** rule engine on: resolved route model slug for in-flight batch(es); tmux session present/absent; **bounded** `capture-pane` tail (watching account, correct session name from routes); known failure substrings (e.g. `model is not supported`, `configured-model`, empty pane after grace). Output: `verdict: attention|ok|unknown`, `codes[]`, `evidenceRefs` (no full pane in stdout — hash or line count + last line preview policy). **Layer 2 — optional when configured:** invoke cheap model via **existing** lane-pinned runtime leaf or documented subprocess boundary (same account constraints as worker launch); input = JSON evidence bundle only; output = same schema + short `summary` + `recommendedOperatorSteps[]` (strings, not shell). **Stdout:** one `WATCH_OBSERVE {json}` per observation cycle (may coincide with but must not replace `WATCH_TICK`). **Durable:** append one JSON line per observation to `reports/watch-observe.jsonl`. **Tick linkage:** optional additive `observe` member on `WATCH_TICK` pointing at last observation id / verdict (document in v1). **Operator doc:** `docs/operator-quick-start.md` — when to trust mechanical `dispatched` vs `WATCH_OBSERVE`. **Specs:** hermetic tests with fake pane text + fake routes; prove observer never calls `EffectExecutor` dispatch/accept; prove placeholder model → `attention` without model call. |
| **Out of scope** | Auto `wt coordinator dispatch authorize`; auto-editing `worker-routes.json`; closing tmux; dequeuing coordinator decision agents (D1–D3); webhooks/notifications (stub field ok); Mediora product code; changing mechanical `verified` semantics for `dispatch-batch`; full `wt doctor` integration |
| **Ownership** | New focused modules under `src/foundation/task/watch/observe/` (rule engine, evidence bundle, emitter); thin glue in `ForegroundWatchMechanicalCycle` or `WatchAttachment`; NVB handler only if a new leaf is required — keep `src/cli.ts` thin |
| **Version** | Bump patch/minor in package manifest **only** if runtime catalog bytes change; document minimum runtime in v1 additive note |

---

## Observation schema (v1, implementer may refine with version field)

```json
{
  "schemaVersion": 1,
  "observationId": "…",
  "laneId": "…",
  "at": "ISO-8601",
  "trigger": "attach|post-dispatch|heartbeat",
  "batchId": "MSP-01",
  "session": "msp-batch-MSP-01",
  "verdict": "ok|attention|unknown",
  "codes": ["ROUTE_MODEL_PLACEHOLDER", "PANE_UNSUPPORTED_MODEL"],
  "route": { "model": "configured-model", "effort": "medium" },
  "layer": "rules|model",
  "summary": "human one-liner",
  "recommendedOperatorSteps": [
    "tmux attach -t =msp-batch-MSP-01",
    "wt coordinator dispatch routes --lane=… --routes=… --apply"
  ]
}
```

**Closed rule codes (minimum):**

| Code | Rule |
| --- | --- |
| `ROUTE_MODEL_PLACEHOLDER` | model ∈ `configured-model`, empty, or other documented template tokens |
| `ROUTE_MODEL_MISSING` | no route entry for in-flight `batchId` |
| `SESSION_ABSENT` | expected worker session not in tmux list (watching account) |
| `PANE_UNSUPPORTED_MODEL` | tail matches unsupported / not supported model pattern |
| `PANE_IDLE_AFTER_DISPATCH` | dispatched + grace elapsed + pane lacks worker progress heuristics (document heuristic; conservative → `unknown` not `ok`) |
| `OBSERVE_CAPTURE_FAILED` | tmux capture error — `unknown`, not silent skip |

Model layer may add codes prefixed `MODEL_` only in `layer: model` records.

---

## Hard boundaries (reject if violated)

1. Observer **must not** call `wt coordinator dispatch authorize`, **must not** write `coordinator/authorizations/*`, **must not** mutate effect journals.
2. Observer **must not** treat tmux prose as **lifecycle authority** (no inferring `accepted` from pane).
3. Observer **must not** block or skip the model-free mechanical pass when observation fails — log `WATCH_OBSERVE` with `verdict: unknown` and continue heartbeat.
4. Default policy: **alert-only**. Optional `wt coordinator escalate` hook is **out of scope** unless implemented as a documented no-op stub behind `observer.config` flag default **false**.

---

## Acceptance criteria

- [ ] v1.md §11.4 **additive** subsection “Lane observation (non-authoritative)” documents triggers, schema, and authority boundary.
- [ ] Hermetic spec: placeholder / bad model route → `WATCH_OBSERVE` `attention` with `ROUTE_MODEL_PLACEHOLDER` or `PANE_UNSUPPORTED_MODEL` without invoking cheap model.
- [ ] Hermetic spec: mechanical dispatch path unchanged — observation failure does not prevent `WATCH_TICK` poll/dispatch stages.
- [ ] Hermetic spec: no `EffectExecutor` side effects from observation modules (grep/architecture test acceptable).
- [ ] Integration or handler spec: `reports/watch-observe.jsonl` appends one line per observation; stdout line matches schema.
- [ ] `docs/operator-quick-start.md` updated (MSP-style incident playbook).
- [ ] `nvb build` + touched suites green; `nvb dist` if runtime catalog changes.

---

## Test plan (operator)

1. Lane with deliberate `configured-model` in routes → watch attach → see `WATCH_OBSERVE` `attention` within one post-dispatch window.
2. Fix routes to real slug (e.g. `gpt-5.6-luna` + effort) → after worker progresses, `verdict` returns `ok` or `unknown`, not false `attention` on benign text.
3. Two lanes, two watches in parallel — observations keyed by `laneId` / session, no cross-lane paths.

---

## Suggested commit message

```
feat(watch): advisory lane observer with rules and optional cheap model
```