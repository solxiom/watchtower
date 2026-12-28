# Implementation brief — operator immutable runtime staging (Problem 1)

**Status:** Ready for implementer  
**Repository:** `/home/kavan/Projects/watchtower` only  
**Goal:** After `nvb dist` + `npm install -g ./dist`, an operator can run `wt init … --runtime=<version> --dry-run` without pre-staging runtimes manually; init preflight must not fail with “compatible immutable runtime unavailable” when the requested version matches the **packaged** CLI release.  
**Blocks:** Mediora `wt init m1-server-platform --dry-run` (currently exit 4 `ERR_PREFLIGHT_FAILED`).  
**Prepared:** 2026-12-28

---

## Problem statement (simple)

`npm install -g ./dist` installs the **`wt` CLI** only. Lane init calls `RuntimeCatalog.getRuntimeRoot(version)`, which expects runtime and knowledge trees already published under the Watchtower **data home** (`WATCHTOWER_DATA_HOME` or XDG default). **No production CLI path calls `RuntimeCatalog.stageRuntime` / `stageKnowledge`** today — only tests and fixtures do.

Normative spec **already requires** init preflight to “stage the selected runtime and knowledge versions” ([`docs/spec/v1.md` §11.1 step 10](https://github.com/solxiom/watchtower/blob/main/docs/spec/v1.md)). Implementation is **missing**; this is a **product gap**, not operator misconfiguration.

---

## Pre-flight

```sh
cd /home/kavan/Projects/watchtower
nvb build
nvb test    # record baseline; development NVB may have known failures — note in report
nvb dist
npm install -g ./dist
wt version --json
```

Read:

1. `AGENTS.md`
2. `docs/spec/v1.md` §7.1 (data home), §11.1 init preflight (step 10)
3. `docs/spec/nirvana-integration-architecture.md` §6 (`wt:runtime:*` namespace intent)
4. `src/foundation/runtime/catalog/index.ts` — `stageRuntime`, `stageKnowledge`, `getRuntimeRoot`
5. `src/foundation/init/InitPreflightHost.ts` — `runtimeRoot()` (current failure site)
6. `src/foundation/init/InitPlanner.ts` — how `plan.runtime` is filled
7. `src/foundation/upgrade/VersionReportService.ts` — `packageRoot`, `packagedRuntime()`, `packagedKnowledge()`
8. `spec/foundation/fixtures/initEffectFixture.ts` — `stageRuntime` / `stageKnowledge` (test pattern, not operator path)
9. `spec/integration/installedInitLifecycle.spec.ts` — still **manually** stages before init; after this brief, add proof that **global install alone** suffices

**Ecosystem pin:** `1.0.0-alpha` (`nira.json`).

---

## Assignment

| Field | Value |
| --- | --- |
| **Task ID** | WATCHTOWER-OP-RUNTIME-01 |
| **In scope** | Stage packaged `runtime/` + `knowledge/` (and any merged `runtime-nvb` bytes required by `runtime/manifest.json` asset paths) from the **installed package root** into `RuntimeCatalog`’s immutable store when init (or a dedicated ensure command) needs a compatible version |
| **Out of scope** | Mediora packs, pack sealing, coordinator TUI, Nirvana repo changes |
| **Preferred trigger** | Implement spec step 10 on **`wt init` preflight** when `--runtime=<v>` is set and version is compatible with packaged manifests but not yet installed; optional thin `wt runtime ensure --version=<v>` if init wiring needs a separable entry (must match v1 command table update if public) |

---

## Technical direction (investigate and confirm in source)

1. **Packaged layout** (after `nvb dist`, under global package root):
   - `runtime/manifest.json` — `RuntimeManifestV1` (`runtimeVersion` e.g. `0.1.0`)
   - `knowledge/manifest.json` — `KnowledgeManifestV1` (`knowledgeVersion` e.g. `0.1.0`)
   - `runtime-nvb/` — task catalog + NVB module (lane `LaneTaskProfileInstaller` expects paths under staged runtime root)
   - Validate with `node scripts/validatePackagedDistribution.mjs` after dist

2. **Staging API** (already exists): `new RuntimeCatalog().stageRuntime(version, manifest, sourceDir)` and `stageKnowledge(...)`. The `sourceDir` tree must match post-stage layout (`manifest.json` at version root + all manifest assets). Discover the **correct source directory composition** from dist (may require merging `runtime-nvb` into the tree referenced by `runtime/manifest.json` — trace RT-03/RT-04 acceptance and dist tasks in `nvb/distributionStaging.nvb.json`).

3. **Wire staging** before `InitPreflightHost.runtimeRoot()` throws:
   - If `!catalog.isRuntimeInstalled(version)` (and knowledge likewise), stage from `VersionReportService` package root when `packagedRuntime().runtimeVersion === version` (and knowledge compatible).
   - Idempotent: if already installed and valid, no-op.
   - Fail closed on checksum / manifest mismatch with clear `ERR_*` remediation.

4. **Do not** break tests that use isolated `WATCHTOWER_DATA_HOME` fixtures; injections via existing `RuntimeCatalogOptions.dataRoot` must still work.

---

## Acceptance criteria

- [ ] Fresh machine simulation: `rm -rf` relevant data-home runtimes (or use temp `WATCHTOWER_DATA_HOME`), `npm install -g ./dist`, then **`wt init test-lane --dry-run`** against any valid sealed pack fixture **without** calling test `stageRuntime` helpers — preflight passes **runtime** check (pack validation may still fail separately; that is Mediora Problem 2).
- [ ] **Mediora reproduction** (runtime slice only):

  ```sh
  export WATCHTOWER_DATA_HOME=~/wt-data-smoke   # optional isolated home
  cd /home/kavan/Projects/mediora
  wt init m1-server-platform --tmux-prefix=msp \
    --impl-pack=docs/agent/implementation-packs/m1-server-platform \
    --coordinator-routing=docs/agent/watchtower/routing.json \
    --scope=docs/agent/watchtower/scope.json \
    --runtime=0.1.0 --dry-run --json
  ```

  Expect: **no** `Install a compatible immutable runtime version before init.`  
  (Unsealed draft pack refusal is acceptable until Problem 2 is solved.)

- [ ] `wt version --json` lists installed runtime/knowledge under data home after first successful stage.
- [ ] New or extended **integration spec** proving global install → stage → init dry-run without fixture manual staging.
- [ ] `docs/operator-quick-start.md` updated with explicit “first init stages runtime” (or `wt runtime ensure`) — no undocumented manual steps.
- [ ] `docs/spec/v1.md` §11.1 step 10 marked ✅ when behavior matches.
- [ ] `nvb test` / focused specs green for touched areas; `nvb dist` + `validatePackagedDistribution.mjs` pass.

---

## Evidence to attach

- Commands, exit codes, `wt version --json` before/after
- Data home path used (`echo $WATCHTOWER_DATA_HOME` or default XDG)
- Mediora dry-run JSON envelope (redact machine paths if needed)
- Short note: root cause = missing production wiring from packaged dist → `RuntimeCatalog.stage*`

---

## Explicit non-goals

- Pack acceptance, `pack-acceptance.json`, or Mediora milestone-log `acceptanceRef` fixes (Problem 2)
- Changing Mediora `routing.json` / `scope.json` contents beyond what init requires

---

## Suggested commit message (Watchtower repo)

```
fix(wt): stage packaged runtime and knowledge on init when not installed
```