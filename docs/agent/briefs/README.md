# Watchtower agent briefs

Committed briefs for implementer/reviewer agents (operator dispatch).

**Unix account (every brief):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — agent logins `kavan2`/`kavan3`/… must run builds, `nvb dist`, `npm install -g`, and `wt` **as `kavan`** (`sudo -iu kavan`).

## Mediora lane automation unblock — ✅ complete on `main` (2026-12-28)

Ship **`watchtower` @ `0.1.5`** (CLI + packaged runtime/knowledge manifests). Operator: `nvb dist` → `npm install -g ./dist` as `kavan`, stage runtime **0.1.5** on lanes, then Mediora **G1** worktrees.

| Brief | Task ID | Purpose |
| --- | --- | --- |
| [WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md](WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md) | `WATCHTOWER-RT-NVB-EXEC-02` | ✅ **done** — staged NVB closure (`c86b55e`, runtime **0.1.2+**) |
| [WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md](WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md) | `WATCHTOWER-WATCH-CA13-01` | ✅ **done** — foreground mechanical poll cycle (`f3218e6`) |
| [WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md](WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md) | `WATCHTOWER-WORKER-JOURNAL-POLL-01` | ✅ **done** — poll reads **`state/worker-events.jsonl`** (`bc52938`, runtime **0.1.3+**) |
| [WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md](WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md) | `WATCHTOWER-WATCHER-DISPATCH-01` | M0 `dispatch-batch` from unique ready-set (0.1.4) — done |
| [WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-INTEGRATION.md](WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-INTEGRATION.md) | `WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-01` | `wt coordinator dispatch subjects\|authorize\|routes` — **done** |
| [WATCHTOWER-WORKER-EVENT-WRITER-INTEGRATION.md](WATCHTOWER-WORKER-EVENT-WRITER-INTEGRATION.md) | `WATCHTOWER-WORKER-EVENT-WRITER-01` | **`wt worker event append`** + leaf — **done** (`0.1.5`) |
| [WATCHTOWER-WATCHER-ACCEPT-INTEGRATION.md](WATCHTOWER-WATCHER-ACCEPT-INTEGRATION.md) | `WATCHTOWER-WATCHER-ACCEPT-01` | `accept` on watch — **done** (`b84141d` on `main`; review when ready) |
| [WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01.md](WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01.md) | `WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01` | ✅ **done** — merged `main` (`4ba502a`) |
| [WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md](WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md) | `WATCHTOWER-STATUS-DASHBOARD-01` | ✅ **done** — merged `main` (`993d686`) |
| [WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md](WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md) | *(folded into dashboard)* | Per-batch tmux list — see dashboard brief |
| [WATCHTOWER-OPERATOR-RUNTIME-STAGING.md](WATCHTOWER-OPERATOR-RUNTIME-STAGING.md) | `WATCHTOWER-OP-RUNTIME-01` | **Problem 1** (done) — stage runtime on init |
| [WATCHTOWER-WATCH-LANE-OBSERVER-01.md](WATCHTOWER-WATCH-LANE-OBSERVER-01.md) | `WATCHTOWER-WATCH-LANE-OBSERVER-01` | ✅ **done** — advisory `wt watch` smoke (rules + optional cheap model); non-authoritative |
| [WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02.md](WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02.md) | `WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02` | ✅ **on `main`**, hardened in **0.1.8** — dispatch-edge guardianship, tmux observer agent, `WATCH_OBSERVER_*` config, lifecycle attention, notify, `wt status` row, remedy flags |
| [WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01.md](WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01.md) | `WATCHTOWER-WATCH-AUTO-REVIEW-DISPATCH-01` | ✅ **done** — auto reviewer tmux on implementer handoff (`dispatch-reviewer`) |
| [WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03.md](WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03.md) | `WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03` | ✅ **committed** — `d466c5f` on `feat/worker-agent-signals-03`; `wt worker signal emit` + observer drain; [launch prompt](WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03-agent-launch-prompt.md); [AGENT-STOP-SIGNAL-RULE.md](AGENT-STOP-SIGNAL-RULE.md) |
| [WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md](WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md) | `WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04` | ✅ **on `main`** — `b3afdae`, hardened in **0.1.8**; post-accept auto authorize + routes + dispatch + non-interactive publish; session closing moved to **05**; [launch prompt](WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04-agent-launch-prompt.md) |
| [WATCHTOWER-OPENCODE-2-SUPPORT-01.md](WATCHTOWER-OPENCODE-2-SUPPORT-01.md) | `WATCHTOWER-OPENCODE-2-SUPPORT-01` | ⏳ **active** — OpenCode CLI 2.6.7 flag compatibility (`--pure` / `--dir`); unblock install specs on operator machine |
| [WATCHTOWER-WATCH-CLOSE-WORKERS-05.md](WATCHTOWER-WATCH-CLOSE-WORKERS-05.md) | `WATCHTOWER-WATCH-CLOSE-WORKERS-05` | ⏳ **not started** — close the worker sessions of an accepted batch (split from **04**) |

**Deferred (not Mediora-gate):** D1–D3 decision-agent dequeue cycles, RM-12 read-model pack, independent **ACCEPT-01** review (optional). **CA-22** (streaming/notifications UI) remains separate; **02** closes the **watch attachment** operator gap first.

Normative packs under `docs/spec/implementation/` remain authoritative for RT-/CA- batch acceptance; the briefs above were **focused operator dispatches** for the Mediora `wt watch` gate — now closed on `main`.