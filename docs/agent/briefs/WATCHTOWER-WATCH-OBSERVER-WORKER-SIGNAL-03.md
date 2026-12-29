# Implementation brief — worker agent signals (wake lane observer on agent stop)

**Status:** 🔎 Implemented on `feat/worker-agent-signals-03`, awaiting review  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03`  
**Owner pain:** Implementer/reviewer/coordinator-adjacent tmux agents **stop** (idle, blocked, question, outcome ready, review done, context limit, operator interrupt) but the **lane observer** only learns from **heartbeat scans** (~2 passes × ~150s mechanical tick). The operator or a separate Cursor/Grok session must **poll panes** manually. Side automation needs: **agent stops → durable signal → observer wakes → triage → escalate or continue**.  
**Prepared:** 2026-12-29  
**Depends on:** `WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02` (✅ `7217f10` + `3436bb2`), `WATCHTOWER-WORKER-EVENT-WRITER-01` (✅ `wt worker event append`), `ObserverAgentSession`, `ForegroundWatchMechanicalCycle` observe stage  
**Parallel-safe:** Yes — **new** `state/worker-agent-signals.jsonl` + `worker signal emit` + observe **drain** path. Do **not** reopen reviewer handoff-session naming (`3436bb2`) unless a spec proves a regression.  
**Lane trial (operator):** Mediora **`m1-server-platform`** on **MSP-03** after **`nvb dist` → `npm install -g ./dist`** and watch restart — not MSP-02 rework.

---

## Gap statement

| What operators expect | Shipped today | This brief |
| --- | --- | --- |
| When a **worker agent** pauses or finishes a turn, something **notifies** the lane observer **immediately** | Observer runs on **attach / post-dispatch / heartbeat** only; no worker-initiated wake | **`wt worker signal emit`** append + watch pass drain with trigger **`worker-signal`** |
| Dispatch/review **prompts** teach durable **events** (`handoff` / `accept`) but not **“I stopped, please look”** | `workerLaunchCommand.ts` injects **`wt worker event append`** footer only | Add **signal footer** beside event footer (implementer + reviewer packaged launch) |
| Observer **triage** without waiting for human | Rules + optional tmux observer agent; attention via **`WATCH_OPERATOR_ATTENTION`** on lifecycle rules | Pending signals → **bounded lane card** pushed via **`ObserverAgentSession.send`** + optional attention record |
| Coordinator / advanced human only when needed | No structured “agent asked for help” channel | Signal reasons **`blocked`**, **`question`**, **`other`** → **`attention`** path; **`outcome-ready`** / **`review-done`** → observer inspects before operator |

**Authority (unchanged):** Worker signals are **not** worker lifecycle events. They do **not** accept batches, authorize dispatch, or replace **`wt worker event append`**. Observer action remains **advise / notify / policy remedies** from **02** — no new auto-`dispatch authorize`, no killing reviewer sessions on reject, no pane-text acceptance.

---

## Coordinator note — discard incomplete WIP

An operator session started **partial** worker-signal code on `main` without approval. That work was **`git stash`**’d as **`coordinator-worker-signal-wip-discard-for-brief-03`**. **Do not `stash pop`**. Implement **only** from this brief on a **feature branch** from current **`main`** (`3436bb2` or newer).

---

## Problem statement (incident pattern)

1. Implementer hits AUTH/config blocker, records **`blocked`**, tmux dies or sits idle — observer may still show benign **`ok`** until the next lifecycle pass.
2. Reviewer finishes reading diffs but has **not** yet run **`accept`** — mechanical watch does not know the pane is idle waiting for judgment.
3. **`wt-developer`** or other operator-dispatched agents finish a slice and **stop** — no lane journal entry, no observer wake.
4. Parent coordinator (human/Grok) is not pinged unless someone attaches tmux manually.

**Product outcome:** Any dispatched lane or Watchtower implementer agent, when it **stops for any reason**, runs one **`wt worker signal emit`** line. The next observe processing (immediate **extra** pass when possible, else next heartbeat) **drains** pending signals, runs targeted pane looks, updates the observer tmux agent, and emits **`WATCH_OPERATOR_ATTENTION`** when configured.

---

## Pre-flight

**Unix account:** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && git checkout main && git pull --ff-only origin main 2>/dev/null; git checkout -b feat/worker-agent-signals-03 && nvb build'
```

Read (in order):

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`, `docs/spec/architecture/foundation-agent-guardrails.md`
2. `docs/spec/v1.md` §11.4 (observer non-authoritative boundary — **extend** §11.4 with worker signals subsection)
3. `docs/agent/briefs/WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02.md` (notify, observer tmux, `LIFECYCLE_*`)
4. `src/foundation/lane/workerEvents/*` (writer lock + sequence pattern — **mirror**, do not duplicate logic inline in CLI)
5. `src/foundation/task/watch/observe/WatchLaneObserver.ts`, `ObserverAutomation.ts`, `watchObserveContracts.ts`
6. `src/foundation/runtime/tmuxPane/ObserverAgentSession.ts`
7. `runtime-nvb/handlers/tmux/workerLaunchCommand.ts`
8. `docs/spec/implementation/pre-handoff-self-audit.md`

---

## Assignment

### A. CLI — `wt worker signal emit`

**Syntax (human + `--json`):**

```text
wt worker signal emit \
  --workspace=<laneDir> \
  --lane=<laneUuid> \
  --role=implementer|reviewer|coordinator-worker|other \
  --batch=<batchId> \
  --session=<tmuxSessionName> \
  --reason=idle|blocked|question|outcome-ready|review-done|handoff-pending|other \
  [--message=<single-line text>] \
  [--correlation=<uuid>] \
  --json
```

**Rules:**

- Subcommand lives under existing **`wt worker`** group next to **`event append`** (extend `WorkerCommand` routing; help + `help/commands/worker.hlp.json`).
- Validate lane binding (workspace + lane id) like worker event writer.
- **`reason`** closed enum; reject unknown values fail-closed.
- **`message`**: optional, max **512** chars, no control chars; required when **`reason=other`**.
- **Idempotency:** optional **`--correlation`**; duplicate correlation while prior signal still **`pending`** returns same record (document semantics).
- Output **`--json`:** `{ signalId, sequence, emittedAt, pending: true }`.

**Non-goals:** No `signal list` required for v1; observer drain is the consumer.

### B. Durable journal — `state/worker-agent-signals.jsonl`

**Path constant:** add `WORKER_AGENT_SIGNAL_JOURNAL_PATH` in `src/contracts/` (alongside worker events).

**Line shape (`WorkerAgentSignalRecordV1`):**

| Field | Type | Notes |
| --- | --- | --- |
| `schemaVersion` | `1` | |
| `sequence` | int | contiguous from 0 per lane |
| `signalId` | uuid | unique |
| `emittedAt` | ISO8601 | |
| `role` | enum | matches CLI |
| `batchId` | string | optional for `other` |
| `session` | string | tmux session name |
| `reason` | enum | matches CLI |
| `message` | string? | |
| `correlationId` | string? | |
| `status` | `pending` \| `drained` \| `superseded` | observer mutates on drain |
| `drainedAt` | ISO8601? | |
| `observePassId` | string? | tie to `WATCH_OBSERVE` |

**Persistence:**

- Append under **`state/lane.lock`** with **fsync** before cursor advance (same discipline as worker events).
- Cursor file: **`state/worker-agent-signals.cursor.json`** with `{ nextSequence, lastDrainedSequence }` or byte offset — pick one pattern and match worker-event poll style.
- Implement in focused capsule: `src/foundation/lane/workerSignals/` (writer, parser, drain, cursor) with barrel `index.ts` — **no** giant `WorkerCommand` helpers.

### C. Watch observe — drain pending signals

On each **`WatchLaneObserver`** pass (and **additionally** when watch loop can schedule a **lightweight** observe-only beat is **out of scope** — instead):

1. **At start of observe stage** (before or after lifecycle rules — document order): read **pending** signals with `sequence > lastDrained`.
2. Set **`ObserveTrigger`** = **`worker-signal`** (already reserved in types — wire end-to-end).
3. For each pending signal (cap **8** per pass): run **scoped** pane read for `session`; merge into **lane card** (`laneCard.ts` already has a stub for `workerSignals` in coordinator WIP — implement properly).
4. Mark signals **`drained`** atomically in same lock as journal append update (or append status lines if you use event-sourced style — prefer single journal update field for v1).
5. If any signal has `reason` in **`blocked` \| `question` \| `other`** OR pane rules return **`attention`**, emit **`WATCH_OPERATOR_ATTENTION`** (reuse `AttentionNotifier`) with `source: worker-signal` and include `signalId`, `session`, `batchId`.
6. When **`WATCH_OBSERVER_AGENT=on`** and observer session exists, **`ObserverAgentSession.send`** one bounded line summarizing pending signals (use `laneCard` JSON or terse prose ≤ `MAX_LINE`).

**Do not** block mechanical poll/dispatch on observer drain failure — record **`WATCH_OBSERVE_ERROR`** stage failure like other observe errors.

### D. Prompt injection — workers must emit on stop

**Packaged runtime (required):** `runtime-nvb/handlers/tmux/workerLaunchCommand.ts`

- Add **`signalFooter`** parallel to **`eventFooter`**:
  - Text instructs: whenever you **stop** (finished turn, blocked, need operator, ready to record outcome but haven't yet, etc.), run **`wt worker signal emit ...`** **before** exiting the turn.
  - Default **`reason=idle`** when merely pausing; map blocked/question explicitly in prose.
- Implementer and reviewer footers both include **event** + **signal** commands.
- Update **`spec/runtimeNvb/workerLaunchTask.spec.ts`** expectations.

**Observer agent template (required):** bundled prompt under `templates/watch/` (or existing observer prompt path) — same rule for **observer** when it stops mid-triage.

**Lane coordinator scripts:** `runtime-nvb/template/coordinator/launch-reviewer.sh` and `launch-implementer.sh` — if they embed prompt tail, add a one-line comment pointing at packaged footers (no duplicate command strings).

**Out of scope v1:** Mediora committed `coordinator/launch-*.sh` copies refresh only via **`wt upgrade`** / lane template regen — document operator step in handoff, do not edit Mediora repo in this brief.

### E. Agent brief / reviewer rule (documentation)

Update **`docs/agent/briefs/README.md`** and add a short **`docs/agent/briefs/AGENT-STOP-SIGNAL-RULE.md`** (or section in engineering standard) stating:

> **Mandatory:** Every implementer/reviewer/coordinator-worker agent dispatched for lane or Watchtower work must run **`wt worker signal emit`** when stopping for any reason, **in addition to** durable **`wt worker event append`** when a lifecycle outcome applies.

Future briefs should link this rule in **Hard rejects** / **When done** sections.

### F. v1 spec + schemas

- `docs/spec/v1.md` §10.3 command table: add **`wt worker signal emit`**.
- §11.4: subsection **Worker agent signals (03)** — journal path, non-authoritative semantics, observer drain.
- JSON Schema under `docs/spec/schemas/v1/` if other journals have schemas (mirror worker-events pattern).

### G. Escalation matrix (observer behavior)

Document in brief + operator-quick-start addendum:

| Signal `reason` | Observer first action | Escalate when |
| --- | --- | --- |
| `outcome-ready` | Verify pane; remind **`event append handoff`** if missing | handoff not recorded after N passes |
| `review-done` | Verify reviewer pane; remind **`accept`/`reject` append** | journal still missing after N passes |
| `blocked` | Lifecycle + pane rules; **`WATCH_OPERATOR_ATTENTION`** | always notify if `WATCH_OBSERVER_NOTIFY` not `off` |
| `question` | Push card to observer tmux; attention | model or operator |
| `idle` | Cheap pane look only | repeated idle + `LIFECYCLE_*` attention |
| `other` | attention + message text | operator |

**N** default **2** observe passes — config stub `WATCH_OBSERVER_SIGNAL_ESCALATE_AFTER` optional (default 2).

**Forbidden remedies:** killing **`msp-review-*`** on reject; auto **`dispatch authorize`**; writing **`accept`** from observer.

---

## Acceptance criteria

- [ ] `wt worker signal emit` appends valid lines; concurrent emits serialize on `lane.lock`.
- [ ] Hermetic spec: emit → drain → `pending` → `drained`; cursor monotonic.
- [ ] Observe pass with pending signal uses trigger **`worker-signal`** and includes signals in `WATCH_OBSERVE` payload / lane card.
- [ ] `WATCH_OPERATOR_ATTENTION` emitted for `blocked`/`question` with `source: worker-signal` when notify not `off`.
- [ ] `ObserverAgentSession.send` called once per pass with pending signals (mocked in spec).
- [ ] `workerLaunchTask.spec.ts` updated; packaged import record regenerated if handler hash changes.
- [ ] `nvb build` green; focused specs for `workerSignals` + `watchObserve` touched files.
- [ ] Operator handoff doc: **`.local/agent-reports/operator/WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03.md`** with MSP-03 trial steps.

**Runtime catalog:** bump **only** if `runtime-nvb` bytes change (`task-catalog.json` + `runtime/manifest.json` digest). CLI-only changes may stay **0.1.5** — justify in handoff.

---

## Suggested commit message

```
feat(worker): worker signal emit wakes lane observer on agent stop
```

---

## Proof commands (implementer)

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build'
node ./node_modules/.bin/jasmine --config=spec/support/jasmine.json --filter='WorkerAgentSignal|workerLaunchTask|WatchLaneObserver'
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb dist && npm install -g ./dist'
```

Operator smoke on lane home:

```sh
wt worker signal emit --workspace="$LANE_DIR" --lane="$LANE_ID" --role=implementer \
  --batch=MSP-03 --session=test-session --reason=question --message='smoke' --json
# attach wt watch; expect worker-signal observe + attention within one pass
```