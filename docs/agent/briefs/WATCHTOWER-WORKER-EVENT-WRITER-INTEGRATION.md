# Implementation brief — durable worker-event writer (`state/worker-events.jsonl`)

**Status:** ✅ Done (`WATCHTOWER-WORKER-EVENT-WRITER-01`, `c8f8181`, runtime **0.1.5**)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-WORKER-EVENT-WRITER-01`  
**Blocks:** Workers and reviewers **recording** `handoff` / `blocked` / `accept` / `reject` so **`coordinator.poll-triggers`** (0.1.3+) and **`wt watch`** react without hand-edited JSONL  
**Prepared:** 2026-12-28  
**Depends on:** **`WATCHTOWER-WORKER-JOURNAL-POLL-01`** (poll reads **`state/worker-events.jsonl`**); lane on **runtime ≥ 0.1.3** for watch integration proofs  
**Parallel-safe with:** **`WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-01`** (different ownership: `foundation` append + `runtime-nvb` leaf / CLI vs coordinator authorize)

---

## Problem statement

**Normative:** `docs/spec/v1.md` §13 and `docs/spec/v1-contracts.md` §9 — authoritative worker lifecycle events are append-only **`$defs.durableEvent`** lines in **`state/worker-events.jsonl`**, with contiguous **`sequence`**, **`fsync`** before cursors treat a record as visible, and role/type rules (`implementer`: `handoff`|`blocked`; `reviewer`: `accept`|`reject`|`blocked`).

**Shipped today:**

- Poll and mechanical watch **consume** worker journal appends (**0.1.3**).
- **`knowledge/guides/durable-worker-events.md`** still teaches `./coordinator-worker-event.sh …` writing a **legacy path**; **v1.md §13** supersedes that layout — the **package does not ship** the script or any append path.
- Specs and tests **manually** `appendFileSync` JSON lines (`queueFixtures.durableEvent`, integration specs).
- **`workerLaunchCommand.ts`** does **not** inject an event command into worker prompts yet.

Operators and workers cannot close the loop: dispatch may start tmux, but **verdicts do not reach the watcher** without ad hoc journal edits.

---

## Pre-flight

**Unix account (mandatory):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — run as **`kavan`**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb dist && npm install -g ./dist && wt version --json'
```

Prove poll sees manual appends today (baseline):

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb test --spec=workerJournalPoll'
```

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/v1.md` §13, §11.4 (worker-events producer gap if listed)
3. `docs/spec/v1-contracts.md` §9 (append + fsync + sequence)
4. `src/contracts/events.ts`, `src/contracts/types.ts` (`WorkerEventPayloadV1`, `validateEventCompatibility`)
5. `src/foundation/gitAcceptance/gitAcceptanceOwnership.ts` (`readWorkerEventJournal`, path helper)
6. `src/foundation/effect/effectJournal.ts` (bounded read, `nextSequence` pattern)
7. `src/foundation/effect/nodeEffectFileSystem.ts` (`appendLine`, fsync behaviour)
8. `src/foundation/init/initLocks.ts`, `docs/spec/v1.md` §14 (`state/lane.lock` + `flock`)
9. `runtime-nvb/leaves/` + `task-catalog.json` (leaf registration pattern)
10. `spec/foundation/coordinatorQueue/workerJournalPoll.spec.ts`, `spec/contracts/types.spec.ts`
11. Pre-handoff: `docs/spec/implementation/pre-handoff-self-audit.md`

**Ecosystem pin:** `1.0.0-alpha`.

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | One **foundation-owned** append API that, under **`state/lane.lock`**, allocates the next **`sequence`**, mints **`eventId`**, validates role/type/payload, writes one canonical JSON line to **`state/worker-events.jsonl`**, and **`fsync`**s. Expose it through **both**: (1) **`wt worker event append`** (help + `--json`, closed argv — no shell injection), and (2) a **packaged runtime leaf** `runtime-nvb/leaves/coordinatorWorkerEvent.sh` (or equivalent audited name) invoked from worker tmux sessions via a **stable argv contract** documented in `docs/operator-quick-start.md`. Wire **`workerLaunchCommand.ts`** (or dispatch launch parameters) so new workers receive the **exact append invocation** in their prompt/footer (batch, role, session, lane dir). Prove append → **next poll** surfaces the event on a staged lane. Update **normative command table** in `docs/spec/v1.md` §10.3 for the new command. |
| **Out of scope** | Watch **`accept` effects** / M0 sink handling (separate brief); authorization capsule; D1–D3 dequeue; editing locked **`knowledge/`** import bytes (document legacy guide path in **v1.md** / operator docs only); inferring events from tmux scrollback; **`coordinator-events.jsonl`** mirroring |
| **Ownership** | `src/foundation/lane/` or `src/foundation/state/` append module; `src/commands/worker/` (thin); `runtime-nvb/leaves/` + catalog manifest if leaf bytes change; minimal **`workerLaunchCommand.ts`** prompt glue; **no** logic in `src/cli.ts` |

---

## Technical direction (investigate; spec wins)

1. **Locking** — Acquire **`flock`** on `state/lane.lock` (same order as other lane mutators). Refuse if lock unavailable within a bounded timeout; do not append without the lock.

2. **Sequence and identity** — Read the journal with the existing bounded reader (`readWorkerEventJournal` / effect filesystem). **`sequence`** = last record’s sequence + 1, or **0** if absent. Reject gaps, duplicate sequence attempts, or partial tail (fail closed; do not “repair” in the writer). **`eventId`** globally unique (reuse effect id factory pattern or UUID — document choice). **`producer`**: `coordinator-worker-event` (matches existing fixtures). Populate **`laneId`**, **`policyVersion`**, **`correlationId`** from lane install / env contract (investigate `LaneInstallIdentityReader` and worker launch context).

3. **Validation** — Closed input: `type`, `role`, `batch`, `session`; optional `commits` map for **`accept`** only (per §13). Run **`validateEventCompatibility`**. Optional JSON Schema validation against `$defs.durableEvent` if repo already composes it for tests.

4. **Append semantics** — One `open(O_APPEND)` write of UTF-8 line + newline; **`fsync`** file before releasing lock (`v1-contracts.md` §9). Create `state/` with safe modes (**`0755`** dir, **`0644`** file). Refuse world-writable paths.

5. **CLI** — Example shape (adjust to help style):  
   `wt worker event append --lane=<slug> --type=handoff --role=implementer --batch=<id> --session=<tmux-name> [--commits=<json>] [--json]`  
   Resolve lane dir like other commands; never accept arbitrary journal paths.

6. **Leaf script** — Thin wrapper: resolve packaged `wt` or a small **node** helper from **`WATCHTOWER_RUNTIME_ROOT`** / lane pinned runtime — **no** user-controlled shell. Args align with knowledge guide intent: `handoff|blocked|accept|reject` plus batch/session/role flags. Leaf must appear in **`task-catalog.json`** / dist manifest with **`0644`** if shipped.

7. **Launch integration** — After dispatch, worker prompt must tell the agent to run the leaf (or `wt worker event append`) once when finished — one event per session outcome.

**Rejected:** concurrent append without lock; guessing sequence from queue cursor; writer updating `cursor.json` (watcher owns cursor advance after ingest).

---

## Acceptance criteria

- [ ] **Unit:** Role/type matrix — invalid pairs refused with stable reason codes; valid `handoff` / `reject` / `accept` (+ `commits`) serialize to lines that `readWorkerEventJournal` parses.
- [ ] **Concurrency:** Two appends serialized — sequences **0** then **1**; no duplicate sequence under parallel test (hermetic temp lane).
- [ ] **Integration:** Append → `coordinator.poll-triggers` (staged **≥ 0.1.3**) returns a candidate with matching `batchId` / `eventType`.
- [ ] **Integration:** One `wt watch` mechanical tick after append shows poll **not** `no-work` (extend existing spec or add `workerEventWriterIntegration.spec.ts`).
- [ ] **Packaging:** Leaf on disk in `dist`; `validatePackagedDistribution.mjs` passes; `wt doctor` required tools still satisfied.
- [ ] **Docs:** `docs/spec/v1.md` §10.3 lists **`wt worker event append`**; operator-quick-start shows worker footer example; §13 producer gap closed or narrowed.
- [ ] **`nvb dist`**; touched suites green; pre-handoff PASS matrix.

**Runtime version:** **CLI + leaf only** may stay **0.1.4** if catalog/task-catalog unchanged. If you add a **cataloged NVB task** or change profile-visible handler bytes, bump **0.1.5** + document lane upgrade.

---

## Evidence to attach

- Example appended line (redacted)
- `workerJournalPoll` / watch tick JSON snippet showing candidate
- Lock + sequence proof commands
- Launch prompt excerpt showing append instruction
- Reason code table for failures

---

## Relationship

| Brief | Delivers |
| --- | --- |
| Worker journal poll | Watcher **reads** worker events |
| **This brief** | Workers **write** worker events |
| Authorization | Dispatch **start** |
| **Future** | **`accept`** handling on watch path |

---

## Suggested commit message

```
feat(worker): append durable worker events under lane lock
```