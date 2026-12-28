# Implementation brief — staged runtime NVB execution (Problem 3 / RT-08 gap)

**Status:** ✅ Done (`WATCHTOWER-RT-NVB-EXEC-02`, `c86b55e`, runtime **0.1.2+**; lane closure preload in packaged NVB)  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Task ID:** `WATCHTOWER-RT-NVB-EXEC-02`  
**Blocks:** `LaneTaskRunner` actions from a live lane (`coordinator.poll-triggers`, `runtime.smoke`, index/effect tasks); **`wt watch` CA-13 wiring** (sibling brief)  
**Prepared:** 2026-12-28  
**Depends on:** Accepted **RT-08** harness (`distribution/nirvanaDependencyClosure.json`, `installedRuntimeExecution.spec.ts`); **Problem 1** runtime staging (`PackagedRuntimeStager` / init staging) already shipped.

---

## Problem statement

**RT-08** proves the **global npm install** of `@nirvana/watchtower` carries a complete **Nirvana dependency closure** and that `resolvePackagedNvbRunner` finds `@nirvana/builder` under `node_modules/watchtower/...`.

Lane execution uses a **second** tree: the **immutable staged runtime** under `WATCHTOWER_DATA_HOME` (e.g. `~/.local/share/watchtower/runtimes/0.1.0/runtime-nvb/`). Handler modules there **`import '@nirvana/builder'`** (and other `@nirvana/*` edges). That staged directory has **no `node_modules`**. When `NirvanaProcessInvoker` spawns the pinned `nvb.js` runner to execute a catalog task, handler load fails with **`Cannot find package '@nirvana/builder'`** (or equivalent).

So: **init + staging works**, **CLI `wt doctor` passes**, but **packaged lane NVB tasks do not run** — which breaks any automation that calls `LaneTaskRunner` (including `coordinator.poll-triggers`).

This brief closes the gap between **accepted RT-08 install proof** and **lane-pinned immutable runtime execution**, without poisoned cwd/PATH `node_modules` or symlinked ecosystem trees.

---

## Pre-flight

**Unix account (mandatory):** Follow [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md). Use `sudo -iu kavan` when `whoami` ≠ `kavan`; hand off with **`kavan:kavan` ownership**.

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && nvb build && nvb test && nvb dist && npm install -g ./dist && wt version --json'
```

Read:

1. `AGENTS.md`, `docs/development/engineering-and-review-standard.md`
2. `docs/spec/nirvana-integration-architecture.md` §4.5 (narrow `cmd` adapter), §6 (NVB boundary)
3. `docs/spec/v1.md` §12 (`WT_*` environment allowlist), §15 distribution / closure
4. `src/foundation/task/runtime/packagedNvbRunner.ts`, `NirvanaProcessInvoker.ts`, `laneTaskEnvironment.ts`
5. `src/foundation/task/runtime/NirvanaLaneTaskRunner.ts` (spawn boundary)
6. `spec/integration/installedRuntimeExecution.spec.ts` and `spec/integration/support/installedPrefixFixture.ts`
7. `distribution/nirvanaDependencyClosure.json`, `src/foundation/distribution/NirvanaInstallVerifier.ts`
8. Staged layout under `runtime/manifest.json` + `scripts/validatePackagedDistribution.mjs`

**Ecosystem pin:** `1.0.0-alpha` (`nira.json`).

---

## Assignment

| Field | Value |
| --- | --- |
| **In scope** | Make **`LaneTaskRunner.run`** succeed for at least **`runtime.smoke`** and **`coordinator.poll-triggers`** against the **lane-pinned staged runtime** (`0.1.0`) when `wt` is run from **global install**, with hostile cwd/PATH (no Mediora `node_modules`, no watchtower source checkout on `NODE_PATH`) |
| **Out of scope** | Mediora product code; pack seal/status drift fixes; coordinator TUI; changing participating repos’ `nvb.json`; wiring `wt watch` loop (sibling brief) |
| **Ownership** | Runtime invocation environment, NVB child resolution, and/or staged-runtime publication — stay within existing capability modules; no generic helper bag |

---

## Technical direction (investigate; normative spec wins)

Pick a **single** supported strategy consistent with `nirvana-integration-architecture.md` (record choice in handoff):

1. **Closure-aware child environment (preferred if §12 allows)** — Extend the allowlisted NVB child environment so module resolution for handler imports uses the **same transitive closure** as the installed `watchtower` package (e.g. `NODE_PATH` / `NODE_OPTIONS` derived from `createRequire(import.meta.url).resolve('@nirvana/builder')` anchor, without forwarding this process’s full `process.env`). Must remain explicit, bounded, and testable; do not reintroduce cwd `node_modules` or PATH `nvb` fallback.

2. **Stage closure bytes into the immutable runtime tree** — If the runtime manifest can carry a **`node_modules`** (or vendored) subtree with exact RT-08 digests, stage it beside `runtime-nvb/` during `stageRuntime`. Relocation/drift checks must include those bytes.

3. **Compile/bundle handlers** — Reduce handler modules so they do not import external `@nirvana/*` at runtime (only if (1)/(2) are rejected with evidence). Larger diff; justify.

**Do not** “fix” by requiring operators to `npm install` inside Mediora or lane dirs.

Reproduce failure before fix:

```sh
sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && wt doctor --lane=m1-server-platform'
# Add or extend an integration test that calls LaneTaskRunner with action runtime.smoke or coordinator.poll-triggers using only staged runtime root — expect fail pre-fix.
```

---

## Acceptance criteria

- [ ] **Failing proof captured** (test or scripted repro) showing handler/module resolution fail on staged runtime **before** the fix.
- [ ] **Passing proof** after fix: `spec/integration/installedRuntimeExecution.spec.ts` (or successor) extended so **`installedRunOutcome === completed`** for `runtime.smoke` on the **relocated** staged tree, not only catalog lookup pre-spawn.
- [ ] **`coordinator.poll-triggers`** runs to structured completion through `LaneTaskRunner` in a focused spec (lane fixture under temp `WATCHTOWER_DATA_HOME`).
- [ ] **Hostile cwd/PATH** fixture still passes (poisoned `node_modules/.bin/nvb`, no watchtower checkout on `NODE_PATH`).
- [ ] **`nvb test`** green for touched suites; **`nvb dist`** + **`validatePackagedDistribution.mjs`** pass.
- [ ] **`npm install -g ./dist`** (as `kavan`) then Mediora smoke:

  ```sh
  sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/mediora && wt version --json'
  # New or documented one-shot: invoke runtime.smoke or poll-triggers through wt-owned path (doctor probe, `wt` subcommand, or accepted internal test entry) — exit 0, structured ok.
  ```

- [ ] Update **`docs/spec/nirvana-integration-architecture.md`** or **`docs/spec/v1.md`** only if the child-env contract changes (§12 allowlist).
- [ ] Handoff documents chosen strategy, `NIRVANA_API_GAP` if any, and exact commands.

---

## Evidence to attach

- Before/after test output (`nvb test` focused + full if feasible)
- `wt version --json`, data-home runtime path
- Redacted `LaneTaskRunner` action result JSON for `runtime.smoke` and `coordinator.poll-triggers`
- Note: relationship to **RT-08** (install closure) vs **staged runtime** (lane execution)

---

## Explicit non-goals

- Full MSP batch tmux dispatch (sibling **wt watch** brief + effect executor)
- Fixing Mediora `wt status` false `IMPLEMENTATION_PACK_DRIFT`

---

## Suggested commit message

```
fix(runtime): resolve Nirvana closure for lane-pinned NVB task execution
```