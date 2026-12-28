# Watchtower agent briefs

Committed briefs for implementer/reviewer agents (operator dispatch).

**Unix account (every brief):** [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md) — agent logins `kavan2`/`kavan3`/… must run builds, `nvb dist`, `npm install -g`, and `wt` **as `kavan`** (`sudo -iu kavan`).

## Mediora lane automation unblock (2026-12-28)

| Brief | Task ID | Purpose |
| --- | --- | --- |
| [WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md](WATCHTOWER-STAGED-RUNTIME-NVB-EXECUTION-PROBLEM-3.md) | `WATCHTOWER-RT-NVB-EXEC-02` | **Problem 3** — `@nirvana/builder` / closure for lane-pinned staged `runtime-nvb` (`LaneTaskRunner`) |
| [WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md](WATCHTOWER-WT-WATCH-CA13-INTEGRATION.md) | `WATCHTOWER-WATCH-CA13-01` | Wire **`wt watch`** heartbeat to CA-13 poll + mechanical M0 cycle |
| [WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md](WATCHTOWER-WORKER-JOURNAL-POLL-INTEGRATION.md) | `WATCHTOWER-WORKER-JOURNAL-POLL-01` | `coordinator.poll-triggers` reads **`state/worker-events.jsonl`** (0.1.3) |
| [WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md](WATCHTOWER-WATCHER-M0-DISPATCH-INTEGRATION.md) | `WATCHTOWER-WATCHER-DISPATCH-01` | **Next** — close **`WATCHER_DISPATCH_DEFERRED`** (M0 `dispatch-batch` from unique ready-set) |
| [WATCHTOWER-OPERATOR-RUNTIME-STAGING.md](WATCHTOWER-OPERATOR-RUNTIME-STAGING.md) | `WATCHTOWER-OP-RUNTIME-01` | **Problem 1** (done) — stage runtime on init |

**Order:** Problem 3 → CA-13 watch → worker journal poll → **M0 dispatch** → (future) D1–D3 dequeue / decision endpoints. After worker poll, **`wt watch` sees events but does not launch tmux** until **M0 dispatch** lands.

Normative packs under `docs/spec/implementation/` remain authoritative for RT-/CA- batch acceptance; these briefs are **focused operator dispatches** for the two product gaps blocking Mediora today.