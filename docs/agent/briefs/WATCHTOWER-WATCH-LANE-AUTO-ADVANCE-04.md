# Implementation brief — unattended lane advance after accept (authorize + dispatch + publication)

**Status:** Implemented; review of 2026-12-29 rejected it, fixes await re-review\
**Scope amendment (2026-12-29):** (1) By decision of the operator, session closing (§G and the value `on` of `WATCH_LANE_AUTO_CLOSE_WORKERS`) is not part of this brief. It moved to [WATCHTOWER-WATCH-CLOSE-WORKERS-05.md](WATCHTOWER-WATCH-CLOSE-WORKERS-05.md). (2) `WATCH_LANE_PACK_DRIFT_POLICY` decides only whether an authorization is written over drift. The dispatch gate refuses drift under every value, so `attention` warns and prepares but does not launch (§E).\
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04`  
**Owner pain:** After reviewer **accept**, operators expect **`wt watch`** to **advance the sealed pack** — publication settles, **next batch becomes uniquely ready**, **dispatch is authorized**, **implementer tmux starts** — without manual `dispatch authorize`, route edits, or coordinator chat. Today accept can succeed in the journal while the lane sits **idle**, observer **`verdict: ok`**, and **`ready next: MSP-N+1`** only appears on **`wt status`** for humans.  
**Prepared:** 2026-12-29  
**Depends on:** B-track shipped (accept-on-watch, M0 dispatch, uncertain-dispatch recovery, worker-event writer, observer **02**); **coordinate after** or **in parallel with** `WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03` on disjoint paths (04 owns **`task/watch/advance/`** + coordinator authorize automation capsule; 03 owns **`workerSignals/`**).  
**Parallel-safe:** Yes with **03** if 04 does **not** edit `workerSignals/` or duplicate observer drain. **Serial merge preferred:** land **03** first or rebase 04 onto **03** before lane trial.  
**Normative operator bar:** Lane runs **`wt watch`** with **`WATCH_LANE_AUTO_ADVANCE=on`** (see below). Operator may **`wt watch pause-advance`** (or lane hold file) to **opt out** per lane until resumed. Default **off** until operator enables on a lane.

---

## Gap statement (MSP-02 → MSP-03 incident, 2026-12-29)

| Step operators expect | Shipped v1 | This brief |
| --- | --- | --- |
| Reviewer **accept** → journal + effect **record-acceptance** | ✅ on watch path when tick completes | Keep; fix **tick completion** when publication blocks (see §Publication) |
| **publish-commits** without hanging watch | ❌ interactive SSH/git can block Node event loop | Non-interactive publication contract + fail-visible + retry |
| **inFlight** clears; ready set **unique** for MSP-N+1 | Often **`classification: none`** + **`unevaluated: baseline-drift`** + stale **inFlight** | Advance projector + drift policy (§Ready set) |
| **`watch-dispatch.json`** for **next** batch | ❌ one capsule; operator **`authorize --apply`** per batch | **Auto-authorize** from pack-staged policy (§Authorize) |
| **`worker-routes.json`** / **reviewer-routes** for next batch | ❌ manual route file growth | **Route synthesis** from lane `model-plan.md` + pack batch metadata (§Routes) |
| **M0 dispatch-batch** for MSP-N+1 | ✅ when gates pass | Trigger at end of advance pipeline |
| Observer **`attention`** when advance stalls | ❌ **`ok`** after accept | **`LIFECYCLE_ADVANCE_*`** rules (§Observer) |
| Operator **pause** full auto chain | ❌ only “don’t run watch” | **`WATCH_LANE_AUTO_ADVANCE`**, **`state/lane-advance-pause.json`** |

**Explicit non-goals:** Auto **reviewer accept** from pane/model; auto **dispatch** without authorization artifact; D1–D3 judgment dequeue; amending sealed pack content; overriding **human hold** on a batch.

---

## Product outcome

With **04** enabled on a lane:

1. Verified **accept** for batch **N** completes **record-acceptance** and **publish-commits** (or deferral with bounded retry) **without blocking** the mechanical loop indefinitely.
2. When batch **N+1** is **uniquely ready** per pack index + effect journal, watch **writes or rotates** a **watch-dispatch** capsule for **N+1** using **pre-committed dispatch acceptance JSON** and **admitted endpoints** from lane policy — **no operator shell command**.
3. Watch **merges route entries** for **N+1** (implementer + reviewer auto-review) from **`model-plan.md`** parsing rules (bounded subset) or **`lane.dispatch-routes.json`** if operator-authored.
4. **M0 `dispatch-batch`** runs on the same tick when unique ready + capsule + routes align.
5. On failure, **`WATCH_OPERATOR_ATTENTION`** + observer **`LIFECYCLE_ADVANCE_*`** with **actionable codes** (not silent **`ok`**).
6. Operator **`wt lane advance pause`** / **`wt lane advance resume`** (or env flag) stops step 2–4 only; mechanical poll and observer remain.

---

## Configuration (`lane.config.env`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `WATCH_LANE_AUTO_ADVANCE` | `off` | `on` enables post-accept advance pipeline on watch tick |
| `WATCH_LANE_AUTO_AUTHORIZE` | `on` when advance on | Compose + apply capsule for **next ready batch** |
| `WATCH_LANE_AUTO_ROUTES` | `on` when advance on | Merge worker + reviewer routes for target batch |
| `WATCH_LANE_AUTO_DISPATCH` | `on` when advance on | M0 dispatch after authorize in same pass |
| `WATCH_LANE_AUTO_CLOSE_WORKERS` | `off` | Reserved, only `off` is accepted; closing sessions is brief **05** (see the scope amendment) |
| `WATCH_LANE_PUBLISH_NON_INTERACTIVE` | `on` | Refuse/block sync git that prompts; surface **`WATCH_PUBLISH_INTERACTIVE_BLOCKED`** |
| `WATCH_LANE_PACK_DRIFT_POLICY` | `attention` | `block` \| `attention` \| `ignore` for **`IMPLEMENTATION_PACK_DRIFT`** in ready-set (document tradeoffs) |

Pause file (lane state): **`state/lane-advance-pause.json`** `{ "paused": true, "reason": "...", "at": "..." }` — watch checks **before** auto-authorize.

---

## Assignment

### A. Advance pipeline capsule (`src/foundation/task/watch/advance/`)

New focused directory (barrel `index.ts`). **`ForegroundWatchMechanicalCycle`** delegates one **`LaneAdvanceStage`** after accept handling, before dispatch stage (order documented in v1 §11.4).

**Inputs:** ready-set snapshot, effect journal (accept verified, publish phase), `watch-dispatch.json`, worker events cursor, lane config, pause file, pack index reader (existing status projection sources).

**Outputs:** structured **`AdvanceReport`** in **`WATCH_TICK`** as **`advance: { ... }`** (additive JSON).

Stages (each idempotent, journal-backed):

1. **`settleAcceptPublication`** — ensure accept publication not **`uncertain`** forever; retry policy; never stdin prompt (§Publication).
2. **`projectNextReadyBatch`** — single **`candidateBatchId`** or null; clear stale **inFlight** when journal shows **accepted** (§Ready set).
3. **`ensureDispatchAuthorization`** — if auto-authorize on and pause off, call internal **authorize composer** (same validation as CLI, no subprocess): §Authorize.
4. **`ensureWorkerRoutes`** — §Routes.
5. **`maybeDispatchNext`** — invoke existing **`WatchDispatcher`** when capsule batch matches candidate.

**Hard rule:** reuse **`EffectExecutor`**, **`ProposalValidator`**, existing authorize parser modules — **do not** fork validation logic inline in a god file.

### B. Auto-authorize (mechanical, not LLM)

**Source of truth for acceptance records:**

- Lane **`coordinator/dispatch-acceptance/`** tree OR pack-relative paths declared in **`lane.dispatch-policy.json`** (new lane file, template on init):

```json
{
  "schemaVersion": 1,
  "indexAcceptancePath": "docs/agent/watchtower/dispatch-acceptance/m1-server-platform/index.acceptance.json",
  "projectionAcceptancePath": "docs/agent/watchtower/dispatch-acceptance/m1-server-platform/projection.acceptance.json",
  "endpoints": [{ "endpointId": "codex-kavan4-medium", "capacityPoolId": "routine-cycles" }],
  "expiresInHours": 24
}
```

**Behavior:**

- When **next ready batch** = `MSP-03`, compose capsule **`proposal.body.batchId = MSP-03`** with same predecessor records as CLI (committed paths, digests, `wt coordinator dispatch subjects` alignment).
- **`--apply` equivalent** under **`lane.lock`**; write **`coordinator/authorizations/watch-dispatch.json`**.
- Refuse auto-authorize when predecessor acceptances missing, pack drift policy = **block**, or batch marked **manual-only** in policy file.
- Log **`replacedProposalId`** when replacing unspent MSP-02 capsule.

**CLI parity:** `wt coordinator dispatch authorize` remains for manual override; add **`wt lane advance dry-run --lane=`** to print what auto advance would do.

### C. Route synthesis

**Problem:** `worker-routes.json` and `reviewer-routes.json` only list batches operators added by hand.

**v1 approach (required):**

- Parse **`model-plan.md`** tables for **Implementer routing** and **Reviewer routing** (bounded markdown table parser — already used elsewhere or new small capsule under `advance/routePlan/`).
- Map batch row → `{ batchId, osUser, model, effort, cliAdapterId, endpointId }` using lane **`coordinator/endpoints.json`** or admitted endpoint registry.
- **Merge** into route files (preserve other batches); validate against installed capsule.
- If parse fails, **`LIFECYCLE_ADVANCE_ROUTE_UNPLANNED`** + attention; do not dispatch.

**Fallback:** operator-maintained **`coordinator/dispatch-routes.json`** overrides model-plan for listed batches.

### D. Publication without stalling watch

**Problem:** `git.publish-commits` invoked synchronously with SSH passphrase **blocks** ticks (Mediora: `personal_bitbucket2023`).

**Required:**

- Lane task / effect adapter: **`GIT_TERMINAL_PROMPT=0`**, **`SSH_ASKPASS=`** empty, bounded timeout; failure → **`uncertain`** or **`failed`** journal phase, **not** stdin wait.
- **`WATCH_LANE_PUBLISH_NON_INTERACTIVE=on`:** tick continues; emit **`WATCH_PUBLISH_INTERACTIVE_BLOCKED`** attention with operator steps (load key in agent, deploy key, or manual `wt coordinator publication retry`).
- Document operator **ssh-agent** requirement in **`operator-quick-start.md`** § auto-advance.

Optional stretch (separate effect): async publication job — **out of scope** unless needed for acceptance tests; prefer fail-fast + retry next tick.

### E. Ready set / inFlight hygiene

After **verified record-acceptance** for batch **N**:

- Remove **N** from **inFlight** for dispatch purposes.
- Re-run ready-set evaluation so **N+1** can appear in **`candidateBatchIds`**.
- **`baseline-drift`:** when `WATCH_LANE_PACK_DRIFT_POLICY=attention`, authorize the unique ready batch with a warning in **`advance.warnings`**, while the dispatch gate still refuses the launch; when **`block`**, emit **`LIFECYCLE_ADVANCE_PACK_DRIFT`** (operator must re-seal or acknowledge).

### F. Observer integration (**02** extension)

New rule codes (non-authoritative, **attention**):

| Code | When |
| --- | --- |
| `LIFECYCLE_ADVANCE_PAUSED` | pause file set while N+1 ready |
| `LIFECYCLE_ADVANCE_AUTHORIZE_FAILED` | auto-authorize validation refused |
| `LIFECYCLE_ADVANCE_ROUTE_UNPLANNED` | no route for next batch |
| `LIFECYCLE_ADVANCE_PUBLISH_STUCK` | publication uncertain > N ticks |
| `LIFECYCLE_ADVANCE_READY_NO_DISPATCH` | unique ready, capsule mismatch after authorize step |
| `LIFECYCLE_ADVANCE_OK` | advanced or dispatched N+1 (informational, optional log) |

**Forbidden:** observer calling authorize API directly; must observe **`advance`** report from mechanical stage.

### G. Worker session hygiene

Moved to [WATCHTOWER-WATCH-CLOSE-WORKERS-05.md](WATCHTOWER-WATCH-CLOSE-WORKERS-05.md).

### H. CLI + v1 docs

- `wt lane advance pause --lane= --reason=`
- `wt lane advance resume --lane=`
- `wt lane advance status --lane= --json`
- §11.4 **Lane auto-advance (04)**; §10.3 command table
- Cross-link **`WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03`** (signals wake observer when **advance** attention fires)

### I. Lane init template

Ship **`lane.dispatch-policy.json`** template and document **`WATCH_LANE_AUTO_ADVANCE=on`** for Mediora-style lanes.

---

## Acceptance criteria

- [ ] Hermetic: accept N → advance stage → authorize N+1 → dispatch effect prepared (mock git + tmux).
- [ ] Publication blocked by interactive git does **not** block heartbeat; attention emitted.
- [ ] Pause file suppresses authorize+dispatch; resume continues.
- [ ] Observer attention on `LIFECYCLE_ADVANCE_AUTHORIZE_FAILED` in spec fixture.
- [ ] Manual `dispatch authorize` still works when auto advance **off**.
- [ ] `nvb build` green; specs under `spec/foundation/watchAdvance/`.
- [ ] Operator report **`.local/agent-reports/operator/WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md`**.

**Mediora proof (operator):** `m1-server-platform` with advance on, MSP-02 accepted → **MSP-03** `msp-batch-MSP-03` within two ticks (non-interactive git).

---

## Sequencing with brief 03

| Brief | Delivers |
| --- | --- |
| **03** | Worker stop → observer wake |
| **04** | Accept → next batch running without operator authorize |

Together they approach **unattended pack progression**; **04** is the **mandatory** piece for your “authorize unless I pause” requirement.

---

## Suggested commit message

```
feat(watch): auto-advance lane after accept with authorize routes and dispatch
```