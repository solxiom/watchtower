# Implementation brief — watch observer operator automation (tmux agent + escalation + stuck-lane recovery)

**Status:** 🔎 Implemented on `feat/watch-observer-operator-automation-02`, awaiting review  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02`  
**Owner pain:** After **`WATCH-LANE-OBSERVER-01`**, lanes still need a human (or a separate Cursor/Grok session) to notice **blocked + dead tmux**, **handoff without reviewer**, **mechanical idle with work ready**, and to **attach blind** because the **cheap observer model** has no tmux row on `wt status`.  
**Prepared:** 2026-12-29  
**Depends on:** `WATCHTOWER-WATCH-LANE-OBSERVER-01` (✅), `WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01` (✅), `WATCHTOWER-STATUS-DASHBOARD-01` (✅), `ForegroundWatchMechanicalCycle`, `workerLaunchCommand.ts`, `StatusBatchWorkers`  
**Parallel-safe:** Coordinate with any in-flight `CA-22` only at attachment-controller boundaries; this brief **does not** own turn-streaming UI — it owns **watch attachment operator closure**.  
**Supersedes / extends:** Observer **01** remains the non-authoritative smoke baseline; **02** adds **visibility**, **config surface**, **stuck-lifecycle semantics**, and **policy-gated remedies**.

---

## Gap statement (what the operator asked for vs what 01 shipped)

| Operator expectation | Shipped in `WATCH-LANE-OBSERVER-01` | Gap for **02** |
| --- | --- | --- |
| A **fully configurable** cheap model (any slug + effort + CLI adapter), not a single hard-coded invocation path | `WATCH_OBSERVE_MODEL` + `WATCH_OBSERVE_MODEL_EFFORT`; layer 2 wired to **`ToollessClaudeEndpoint` only** | **`WATCH_OBSERVER_*`** config namespace (see below), route via **same adapter ids** as workers (`codex-cli`, `claude`, OpenCode matrix), documented in v1 §11.4 |
| Observer **tmux pane** visible and attachable like implementer/reviewer | Model runs **in-process** on the watch attachment; **no** managed session | **Dedicated observer tmux session** per lane (watching account), named and listed on **`wt status`** with `role: observer` |
| **Contact operator** (human or agent) when attention is needed | **`WATCH_OBSERVE` JSON** + `watch-observe.jsonl` only; **no** notify, **no** `escalate`, no agent spawn | **`WATCH_OBSERVER_NOTIFY`** modes + durable **attention queue** + optional **`wt coordinator escalate`** / operator-session hook (see §Remediation) |
| **Dispatch or relaunch** when panes are ready but mechanical `wt` is idle | **Explicitly forbidden** (v1 §11.4); M0 watch does not re-launch verified dispatch or consume **D2 blocked** | **Policy-gated mechanical remedies** (flags default **off**) for **known-safe** gaps: review relaunch retry, observer-suggested handoff follow-up — **never** silent `dispatch authorize` |
| Stuck lane after **`blocked`** / dead session / AUTH fix | Rules return **`ok`** once `blocked`/`handoff` recorded (`outcomeReported`) — **no attention** | New rule family **`LIFECYCLE_*`** still **non-authoritative** for acceptance but **`attention`** for operator automation |

**Normative anchor:** v1 §11.4 “Lane observation (non-authoritative)” **adds** a subsection “Observer operator automation (02)” describing which remedies may touch **tmux launch** and **coordinator escalate** when explicitly enabled in `lane.config.env`.

---

## Problem statement (incident: Mediora MSP-02, 2026-12-29)

1. Implementer recorded **`blocked`** (AUTH-01); mechanical watch showed **blocked** forever; **tmux session died**; observer heartbeats **`verdict: ok`** (“implementer recorded an outcome”).
2. Operator had to **manually** relaunch `msp-batch-MSP-02` and restart `wt watch` — **`wt` did not feel automatic**.
3. No **`wt status`** row for an observer agent; no cheap model pane to attach; no ping to operator agent.

**Product outcome:** With **02** enabled on a lane, an operator can run **`wt watch`**, see **implementer + reviewer + observer** rows, attach the observer pane, and rely on **attention + notify + optional auto-remedy** for the stuck patterns above — without forking reviewer/implementer scripts as the default path.

### Missing product primitive: **downstream pane guardianship** (dispatcher accountability)

Whenever **agent A dispatches agent B** inside `wt` work, there is today **no durable “guard subscription”** that ties A’s dispatch to **ongoing** inspection of **B’s tmux pane** until B reaches a governed outcome or a human intervenes.

| Dispatch edge (examples) | Dispatcher (who “sent” work) | Downstream pane today | What happens after launch |
| --- | --- | --- | --- |
| `dispatch-batch` | **`wt watch`** (mechanical) | `${prefix}-batch-${batchId}` implementer | **Verified** = session existed ~seconds; then **no guard** unless operator attaches |
| `review-launch` / `dispatch-reviewer` | **`wt watch`** after implementer **`handoff`** | `${prefix}-review-${batchId}-${osUser}` reviewer | Same; failed review pane invisible until manual `wt status` / attach |
| Operator / coordinator **brief dispatch** (e.g. tmux `wt-developer`) | **Human or parent agent** | Ad-hoc session name | **Outside** lane journal — **zero** mechanical guard |
| Future: coordinator **session → D-agent** | Coordinator attachment | Decision-agent tmux | Not wired in M0 |

**01 observer** watches the **lane** generically; it does **not** record *which edge* created a session, *who* is accountable, or *when* guardianship ends. That is why dispatchers (watch, handoff chain, operator) **cannot** be alerted when the downstream pane later hits model picker, AUTH block, idle shell, or death.

**02 must introduce dispatch-edge guardianship:**

1. **Durable edge record** (lane state, e.g. `state/watch-dispatch-edges.jsonl` or extension of existing launch state): each row includes `edgeId`, `kind` (`implementer-dispatch` \| `reviewer-dispatch` \| `observer-dispatch` \| `operator-adhoc` stub), `dispatcherRef` (`watch-mechanical` \| `watch-review-launch` \| `coordinator-session:<id>` stub), `downstream` `{ role, batchId, session, osUser }`, `dispatchedAt`, `causationId` (effect id or handoff `eventId`), `guardStatus` (`active` \| `released` \| `attention`), `releasedAt` + `releaseReason` (worker `handoff`/`blocked`/`accept`/`reject`, session end, or operator ack).
2. **Guard lifecycle:** open edge on **successful tmux launch** (or on operator-registered session); keep **`guardStatus: active`** until downstream **governing worker event** or **`LIFECYCLE_*` / pane rule attention**; then `released` or `attention`.
3. **Observations scoped to edges:** every `WATCH_OBSERVE` / lifecycle record carries optional **`dispatchEdgeId`** so `wt status` and attention logs answer: *who dispatched whom, and what went wrong downstream*.
4. **Notify routes to dispatcher context:** `WATCH_OPERATOR_ATTENTION` includes `dispatchEdgeId` + `dispatcherRef` so the **same operator session / parent agent** that dispatched can subscribe (log tail, escalate, observer tmux card) — mechanical watch is the default dispatcher for implementer/reviewer edges.
5. **`wt status`:** per worker row, show **`guarded: yes|no`** and **`guardSince`**; optional **`attention`** badge when edge is in attention without release.

**Authority unchanged:** guardianship is **observation + notify + policy remedies**; it does **not** make the dispatcher an accept/review authority and does **not** let pane text advance batch state.

**Out of scope v1:** Cursor/Grok **subagent** parent/child protocol (document as operator pattern only); full coordinator-session edge wiring (stub `dispatcherRef` shape only).

---

## Pre-flight

**Unix account:** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build'
```

Read (in order):

1. `docs/agent/briefs/WATCHTOWER-WATCH-LANE-OBSERVER-01.md` (done baseline)
2. `docs/spec/v1.md` §11.4 (authority boundary — extend, do not violate acceptance/dispatch authorize semantics)
3. `src/foundation/task/watch/observe/*` + `watchObserveComposition.ts`
4. `src/foundation/status/StatusBatchWorkers.ts` (implementer/reviewer listing pattern)
5. `runtime-nvb/handlers/tmux/workerLaunchCommand.ts` (session launch shape)
6. `docs/agent/briefs/WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01.md` (handoff → reviewer M0)
7. `docs/operator-quick-start.md` (MSP stuck playbook — update in this batch)

---

## Assignment

### A. Configuration (`lane.config.env`) — canonical **`WATCH_OBSERVER_*`**

Implement **`WATCH_OBSERVER_*` as the operator-facing names**. For one release, **accept legacy `WATCH_OBSERVE_*` as aliases** (same parser); document migration in v1. **Reject** conflicting pairs when both sets disagree.

| Setting | Default | Meaning |
| --- | --- | --- |
| `WATCH_OBSERVER` | `off` | `on` enables observer **01 rules + 02 automation** |
| `WATCH_OBSERVER_MODEL` | none | Model id for observer agent / layer 2 (any supported catalog slug) |
| `WATCH_OBSERVER_MODEL_EFFORT` | `low` | Same closed set as worker efforts (no `minimal`) |
| `WATCH_OBSERVER_CLI_ADAPTER` | `claude` | `claude` \| `codex-cli` \| documented OpenCode adapter id |
| `WATCH_OBSERVER_OS_USER` | watching account | Unix user for observer **tmux** (default: lane watch owner, usually `kavan`) |
| `WATCH_OBSERVER_EVERY` | `2` | Heartbeat passes between lifecycle scans (alias `WATCH_OBSERVE_EVERY`) |
| `WATCH_OBSERVER_DELAY_SEC` | `20` | Post-dispatch probe delay |
| `WATCH_OBSERVER_TAIL_BYTES` | `4096` | Pane evidence cap |
| `WATCH_OBSERVER_AGENT` | `on` when model set | `on` \| `off` — spawn **persistent observer tmux** vs inline-only model call |
| `WATCH_OBSERVER_NOTIFY` | `log` | `off` \| `log` \| `escalate` \| `both` — see §Notify |
| `WATCH_OBSERVER_REMEDY_REVIEW_RETRY` | `off` | `on` re-attempts **review-launch** when handoff pending + no live reviewer (idempotent) |
| `WATCH_OBSERVER_REMEDY_SESSION_ALERT` | `on` | `on` emits **attention** when **verified dispatch** + **SESSION_ABSENT** even if outcome recorded |

**Out of scope for v1 of 02:** auto-editing `worker-routes.json`; auto `dispatch authorize` for a **new** batch; dequeuing full **D1–D3** agents; webhooks (reserve schema field `notifyChannel` stub only).

### B. Observer tmux session (required when `WATCH_OBSERVER_AGENT=on` and model configured)

**Session name (required):** `${TMUX_PREFIX}-observe-${LANE_SLUG}-${osUser}`  
Example: `msp-observe-m1-server-platform-kavan`

**Launch:**

- Create session as **watching account** (`kavan`), same discipline as implementer dispatch: **not** `tmux new-session` as `kavan4`.
- Inner worker runs configured **`WATCH_OBSERVER_CLI_ADAPTER`** + model + effort with a **stable system prompt** (bundled template under `templates/watch/observer-agent-prompt.md` or equivalent).
- Feed **structured lane state** (active batch, phase, last `WATCH_OBSERVE` / lifecycle codes, queue depth summary) via **stdin or prompt footer** on a bounded interval — **no** unbounded pane dumps in the prompt.
- Observer agent **must not** receive effect executor credentials; it may only suggest steps or trigger **remedy flags** wired in this brief.

**Lifecycle:**

- Start session on **watch attach** when observer enabled + agent on; respawn if absent (with backoff); **do not** kill on watch detach (operator may still attach) — document behavior.
- On **`verdict: attention`** from rules/lifecycle, **wake** observer agent with one structured “attention card” message (JSON), rate-limited per batch.

### C. `wt status` integration (required)

Extend **`StatusBatchWorkers`** (or sibling capsule) to list **observer** row:

| COLUMN | observer row |
| --- | --- |
| ROLE | `observer` |
| SESSION | `${prefix}-observe-${laneSlug}-${osUser}` |
| PRESENT | tmux list (watching account) |
| PHASE | derived: `idle` \| `watching` \| `attention` \| `unknown` (from last observation / lifecycle) |
| LAUNCH | `n/a` or `managed` |

**Attach hint** on dashboard when observer enabled: `tmux attach -t =${session}` (same account as implementer rows — **no** `sudo -iu kavan4` mis-hint).

Add **`observerSession`** to `WATCH_TICK` optional block when agent mode on (document in v1).

### D. Dispatch-edge guardianship (required)

Implement §**Downstream pane guardianship** above:

- **Write** edge on implementer `dispatch-batch` verified launch and on **review-launch** success (read causation from effect journal / `review-auto-launch.json` / handoff `eventId`).
- **Release** edge on governing worker event for that `{role, batchId}` or when operator runs documented ack command (e.g. `wt watch guard ack --edge=<id>` — add minimal command or lane task if cleaner).
- **Scope** observer + lifecycle scans: for each **active** edge, evaluate pane + lifecycle rules for **that session** first; emit **`dispatchEdgeId`** on observations and attention records.
- **Status:** expose guard fields on **`batchWorkers`** entries (implementer/reviewer); observer row may guard all active edges.

Hermetic spec: dispatch → edge open → pane failure → **`attention`** with edge id → worker `handoff` → edge **released**; second tick does not re-alert same edge.

### E. Layer 1 extension — lifecycle rules (required)

Add **`LIFECYCLE_*` codes** (rules layer, may yield **`attention`** even when `outcomeReported`):

| Code | Condition | Verdict |
| --- | --- | --- |
| `LIFECYCLE_BLOCKED_STALE` | Latest implementer event is **`blocked`** and older than `WATCH_OBSERVER_BLOCKED_GRACE_MIN` (default 30) and (session absent **or** pane shows no activity) | `attention` |
| `LIFECYCLE_HANDOFF_NO_REVIEWER` | Governing **`handoff`** without reviewer accept/reject; **`reviewLaunches`** refused or no live review session after grace | `attention` |
| `LIFECYCLE_DISPATCH_ZOMBIE` | Launch **verified** in journal + **SESSION_ABSENT** + no newer worker outcome | `attention` |
| `LIFECYCLE_WATCHER_STALE` | Heartbeat older than `2 ×` watch interval while lane active | `attention` |

Update **`observeRules.ts`** / evidence reader; **do not** treat `blocked` alone as terminal **`ok`** when lifecycle codes fire.

### F. Notify (required minimum: `log`; optional: `escalate`)

When an observation or lifecycle scan yields **`attention`** and `WATCH_OBSERVER_NOTIFY` ≠ `off`:

1. **`log`:** append **`reports/watch-operator-attention.jsonl`** (lane-relative) + stderr/stdout line `WATCH_OPERATOR_ATTENTION {json}` (schema versioned).
2. **`escalate`:** call existing **`wt coordinator escalate --reason=…`** through **packaged runtime leaf** with **closed reason text** (no shell injection); respect mutation fences; **dry-run** in tests.
3. **`both`:** log then escalate once per **dedupe key** (`batchId` + code set hash) per watch attachment.

**Future webhook:** optional `notifyChannel` string in attention record only — no HTTP in this batch.

### G. Policy-gated remedies (default **off** except session alert)

| Flag | Allowed action | Authority |
| --- | --- | --- |
| `WATCH_OBSERVER_REMEDY_REVIEW_RETRY=on` | Re-run **`review-launch`** stage same as mechanical cycle | Same as M0 auto-review (no new authorize) |
| `WATCH_OBSERVER_REMEDY_IMPLEMENTER_RELAUNCH` | **Out of scope v1** — document as **operator-only** via existing dispatch recovery | — |

Remedies run **after** notify, **on watch pass**, idempotent, never parallel duplicate tmux sessions.

### H. Model invocation (required)

Replace **Claude-only** assumption in `watchObserveComposition.ts`:

- Select endpoint via **`WATCH_OBSERVER_CLI_ADAPTER`** + existing **endpoint adapter matrix** / Hermes / Codex launch pattern (reuse worker route types where possible).
- **`WATCH_OBSERVER_MODEL`** fully controls model id; effort from **`WATCH_OBSERVER_MODEL_EFFORT`**.
- Hermetic specs: adapter selection from config; **no** network in unit tests (fake endpoint).

When **`WATCH_OBSERVER_AGENT=on`**, layer-2 may **delegate** to the tmux observer agent’s last structured reply file (`state/observer-agent-last.json`) instead of inline CLI — document freshness TTL.

---

## Hard boundaries (reject if violated)

1. Observer automation **must not** write **`coordinator/authorizations/watch-dispatch.json`**, **must not** invent **`dispatch authorize`**, **must not** mark batches **accepted** from pane or model text.
2. **Must not** kill implementer/reviewer sessions automatically in v1 of 02.
3. **Must not** block mechanical poll/dispatch/accept when observer/remedy fails — degrade to `unknown` + log.
4. **Must not** put full pane secrets in stdout; reuse redaction from 01.
5. Keep **`src/cli.ts`** thin; front-door modules stay thin per **`docs/development/engineering-and-review-standard.md`** and foundation/command guardrails (Watchtower — not Nirvana `repo-code-quality-acceptance-rules.md`).

---

## Acceptance criteria

- [ ] v1.md §11.4 additive **02** subsection; `WATCH_OBSERVER_*` table; alias note for `WATCH_OBSERVE_*`.
- [ ] `parseObserveConfig` (or successor) reads **`WATCH_OBSERVER_MODEL`**; legacy alias works.
- [ ] Observer tmux session created on integration fixture; **`wt status`** shows `role: observer` with correct attach hint.
- [ ] **Dispatch edges:** open on implementer/reviewer launch; observation + attention carry **`dispatchEdgeId`**; release on governing worker event; `wt status` shows guard fields.
- [ ] Hermetic: `blocked` + absent session → **`LIFECYCLE_BLOCKED_STALE`** + `attention` (not `ok`) **on active edge**.
- [ ] Hermetic: `handoff` + no reviewer + grace → **`LIFECYCLE_HANDOFF_NO_REVIEWER`** + optional remedy retry when flag on.
- [ ] Hermetic: notify `log` appends **`watch-operator-attention.jsonl`**; escalate path mocked.
- [ ] Architecture/grep test: no `EffectExecutor` **dispatch authorize** from observe modules.
- [ ] `docs/operator-quick-start.md` updated: “automatic lane” checklist with observer row.
- [ ] `docs/agent/briefs/README.md` row for this brief → in progress / done.
- [ ] `nvb build` + touched specs green; `nvb dist` if runtime catalog changes.

---

## Test plan (operator)

1. Mediora lane: enable `WATCH_OBSERVER=on`, set model + `WATCH_OBSERVER_AGENT=on`, restart watch.
2. `wt status` lists **observer** session; `tmux attach` works as **kavan**.
3. Simulate **blocked** + kill implementer tmux → within two heartbeats see **`LIFECYCLE_BLOCKED_STALE`** + attention log.
4. Implementer **handoff** with reviewer routes disabled → **`LIFECYCLE_HANDOFF_NO_REVIEWER`**; enable **`REMEDY_REVIEW_RETRY`** → reviewer session appears.

---

## Agent dispatch

**Implementer:** Claude agent in tmux session **`wt-developer`** (watchtower repo).  
**Launch prompt:** [WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02-agent-launch-prompt.md](WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02-agent-launch-prompt.md)

---

## Suggested commit message

```
feat(watch): observer operator automation with tmux agent, lifecycle attention, and notify
```