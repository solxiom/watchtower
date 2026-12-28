# Watchtower agent briefs

Committed briefs for implementer/reviewer agents (operator dispatch).

**Unix account (every brief):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — agent logins `kavan2`/`kavan3`/… must run builds, `nvb dist`, `npm install -g`, and `wt` **as `kavan`** (`sudo -iu kavan`).

## Mediora lane automation unblock (2026-12-28)

| Brief | Task ID | Purpose |
| --- | --- | --- |
| [WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md](WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md) | `WATCHTOWER-RT-NVB-EXEC-02` | **Problem 3** — `@nirvana/builder` / closure for lane-pinned staged `runtime-nvb` (`LaneTaskRunner`) |
| [WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md](WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md) | `WATCHTOWER-WATCH-CA13-01` | Wire **`wt watch`** heartbeat to CA-13 poll + mechanical M0 cycle |
| [WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md](WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md) | `WATCHTOWER-WORKER-JOURNAL-POLL-01` | `coordinator.poll-triggers` reads **`state/worker-events.jsonl`** (0.1.3) — done |
| [WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md](WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md) | `WATCHTOWER-WATCHER-DISPATCH-01` | M0 `dispatch-batch` from unique ready-set (0.1.4) — done |
| [WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-INTEGRATION.md](WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-INTEGRATION.md) | `WATCHTOWER-WATCH-DISPATCH-AUTHORIZATION-01` | `wt coordinator dispatch subjects\|authorize\|routes` — **done** |
| [WATCHTOWER-WORKER-EVENT-WRITER-INTEGRATION.md](WATCHTOWER-WORKER-EVENT-WRITER-INTEGRATION.md) | `WATCHTOWER-WORKER-EVENT-WRITER-01` | **`wt worker event append`** + leaf — **done** (`0.1.5`) |
| [WATCHTOWER-WATCHER-ACCEPT-INTEGRATION.md](WATCHTOWER-WATCHER-ACCEPT-INTEGRATION.md) | `WATCHTOWER-WATCHER-ACCEPT-01` | `accept` → `record-acceptance` (+ publish) on watch tick — **commit WIP on main, then review** |
| [WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01.md](WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01.md) | `WATCHTOWER-WATCHER-UNCERTAIN-DISPATCH-01` | **Next** — uncertain `dispatch-batch` recovery + `WATCH_TICK` guidance (**after ACCEPT merged**) |
| [WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md](WATCHTOWER-STATUS-OPERATOR-DASHBOARD-01.md) | `WATCHTOWER-STATUS-DASHBOARD-01` | **`wt status` dashboard** — pack % progress, active batch phase, managed tmux, human UI (not JSON dump) |
| [WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md](WATCHTOWER-STATUS-MANAGED-WORKER-SESSIONS-01.md) | *(folded into dashboard)* | Per-batch tmux list — see dashboard brief |
| [WATCHTOWER-OPERATOR-RUNTIME-STAGING.md](WATCHTOWER-OPERATOR-RUNTIME-STAGING.md) | `WATCHTOWER-OP-RUNTIME-01` | **Problem 1** (done) — stage runtime on init |

**Order:** … → dispatch → authorize → worker writer → **accept on watch** → **uncertain dispatch** → then Mediora + `wt watch`.

Normative packs under `docs/spec/implementation/` remain authoritative for RT-/CA- batch acceptance; these briefs are **focused operator dispatches** for the two product gaps blocking Mediora today.