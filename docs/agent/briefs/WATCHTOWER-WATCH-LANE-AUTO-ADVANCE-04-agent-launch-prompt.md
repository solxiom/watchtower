# Agent launch — WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04

You are the **Watchtower implementer** for **unattended pack advance after accept**.

## Assignment

1. Read **`AGENTS.md`**, **`docs/development/engineering-and-review-standard.md`**, **`docs/spec/architecture/foundation-agent-guardrails.md`**.
2. Implement **`docs/agent/briefs/WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md`** on branch **`feat/watch-lane-auto-advance-04`** from **`main`** (after **03** merges or rebase onto it).
3. Coordinate with **`WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03`**: disjoint ownership; do not edit `workerSignals/`.

## Deliverables

- `src/foundation/task/watch/advance/` pipeline + `WATCH_TICK.advance` field
- Auto-authorize from **`lane.dispatch-policy.json`**
- Route synthesis from **`model-plan.md`** (bounded parser)
- Non-interactive **publish-commits** behavior + attention codes
- `wt lane advance pause|resume|status`, observer **`LIFECYCLE_ADVANCE_*`**
- v1 §11.4, specs, operator report **`WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md`**
- **`nvb build`** + focused jasmine

## Hard rejects

- No reviewer accept from pane/model; no authorize without same validation as CLI
- No god-module advance logic in `ForegroundWatchMechanicalCycle.ts` — delegate to advance capsule

## Unix account

All work as **`kavan`** via **`sudo -iu kavan bash -lc`** with **nvm**; **`kavan:kavan`** on touched paths.

Suggested commit:

```
feat(watch): auto-advance lane after accept with authorize routes and dispatch
```

Reply in tmux when done. **Do not commit** unless operator asks.