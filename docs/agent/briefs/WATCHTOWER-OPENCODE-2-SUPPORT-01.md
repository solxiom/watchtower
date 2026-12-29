# Implementation brief — support OpenCode 2.6.7 in the decision-endpoint adapter

**Status:** Not started\
**Task ID:** `WATCHTOWER-OPENCODE-2-SUPPORT-01`\
**Repository:** `watchtower` only. Work as `kavan` ([IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md))\
**Prepared:** 2026-12-29\
**Start from:** `main`, after the 0.1.8 review fixes are merged

## Problem

`OpenCodeEndpointAdapter` is written for OpenCode 1.18.16. The operator's machine has 2.6.7, and every decision call
through the adapter fails there. `v1-contracts.md` requires a compatible installed OpenCode for release acceptance.

Two specs fail because of this. By decision of the operator they **stay failing until this brief ships**; do not skip,
relax, or mark them pending before that:

- `spec/foundation/opencodeExecutableConformance.spec.ts`
- `spec/e2e/endpointAdapterMatrix.spec.ts`, "real-environment finding: … hangs on an unclosed stdin pipe"

## Observed on 2026-12-29 with 2.6.7

| Subject | 1.18.16 | 2.6.7 |
| --- | --- | --- |
| `--version` | `1.18.16` | `opencode v2.6.7` |
| `run --pure` | accepted | `Unrecognized flag`, exit 1 |
| `run --dir <path>` | accepted | `Unrecognized flag`, exit 1; the working directory of the process is used |
| Server | – | Uses a shared background service unless `--standalone` is given |
| Session list | – | `--archived` keeps a scripted run out of it |
| Reasoning effort | – | Part of the model: `provider/model#variant` |
| `--format json` | `step_start`, `text`, `step_finish` | The same three types for a plain answer; `text` still in `part.text`; `step_finish` adds `cost` and `tokens` |
| Stdin closed | completes | completes in 5 s |
| Stdin an open, silent pipe | hangs | still hangs: no output in 75 s |

The two flags are why the matrix spec now sees `execution-failed` instead of `timeout`. The probe was one plain answer
from one free model. Tool use, errors, refusals, and permission requests were **not** observed in 2.6.7.

## Scope

1. **Arguments** (`src/foundation/endpoint/OpenCodeEndpointAdapter.ts`). Send only flags that 2.6.7 knows. Use
   `--standalone`, so a decision neither depends on nor changes the operator's background service, and `--archived`.
   The child's working directory must be the requested workspace. The effort of the endpoint must reach the model.
2. **What `--pure` guaranteed.** Find in the OpenCode 2 documentation what replaces it (plugins, user configuration,
   tools). A decision agent must not gain a tool, plugin, or permission through this change. Never pass `--auto`. If
   there is no equivalent, stop and report it; do not drop the guarantee silently.
3. **Stdin** (`src/foundation/runtime/leaf/NirvanaProcessInvoker.ts`). End the child's stdin for leaf processes. Check
   first whether the pinned `@nirvana/base/terminal` can do it; if not, keep the `NIRVANA_API_GAP` note. Other leaves,
   among them the Git push, use this invoker, so their specs must still pass.
4. **Version and stream** (`src/foundation/endpoint/openCodeEventStream.ts`). Move the pin to 2.6.7 and read the new
   `--version` form. Capture error and tool-use streams from 2.6.7 and add them as fixtures. An unknown event type
   stays an error.
5. **Observer.** `src/foundation/runtime/endpoint/observerCliCommands.ts` already uses the 2.x form. Do not change its
   behaviour; share the argument rules only if that leaves both callers simpler.

**Recommended:** support 2.6.7 only. Refuse another major version with a named reason before a model is called, instead
of keeping two dialects. If 1.18.16 must stay supported, the operator has to say so.

## Out of scope

Implementer and reviewer launches through OpenCode, new CLI commands, Hermes, and installing or changing the operator's
OpenCode.

## Acceptance

- [ ] The conformance spec passes against the installed 2.6.7 without a weaker assertion.
- [ ] The matrix spec's hang finding becomes a proof that a real call completes with a decision.
- [ ] A spec shows that an unsupported version is refused before any model call.
- [ ] A spec shows that a decision call cannot use tools or load plugins, or the report names the gap.
- [ ] After a cancelled call no `opencode` process of that call remains, and the background service still runs.
- [ ] Full suite passes; the version is bumped if a packaged runtime byte changes; `v1-contracts.md` and the release notes name the supported version.
- [ ] Independent review records every gate of `docs/development/engineering-and-review-standard.md` as PASS.
