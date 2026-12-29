# Agent launch — WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03

You are the **Watchtower implementer** (`wt-developer`). The operator **did not** want the coordinator to implement this feature. Your job is the **only** implementation path.

## Assignment

1. Read **`/home/kavan/Projects/watchtower/AGENTS.md`** and **`docs/development/engineering-and-review-standard.md`**.
2. Implement **`docs/agent/briefs/WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03.md`** on branch **`feat/worker-agent-signals-03`** from current **`main`** (`3436bb2+`).
3. **Do not** `git stash pop` **`coordinator-worker-signal-wip-discard-for-brief-03`** — that was rejected coordinator WIP.

## Deliverables (check before handoff)

- **`wt worker signal emit`** CLI + journal **`state/worker-agent-signals.jsonl`** + cursor under lane lock.
- Watch observe **drains** pending signals; trigger **`worker-signal`**; lane card + **`ObserverAgentSession.send`**.
- **`runtime-nvb/handlers/tmux/workerLaunchCommand.ts`**: signal footer beside event footer (implementer + reviewer).
- v1 §10.3 / §11.4, help JSON, specs, **`docs/agent/briefs/AGENT-STOP-SIGNAL-RULE.md`**, brief README row.
- **`nvb build`** green; jasmine `--filter` on touched specs; **`nvb dist`** if runtime-nvb changes.
- Report **`.local/agent-reports/operator/WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03.md`**.

## Hard rejects

- No auto dispatch authorize; no reviewer session kill on reject; no accept from pane/model.
- Thin command modules; **`src/foundation/lane/workerSignals/`** capsule — no helper bags in `WorkerCommand.ts`.
- Extensionless imports; PascalCase classes; lowerCamelCase dirs.

## Unix account (mandatory)

Run as **`kavan`**: `sudo -iu kavan bash -lc 'source /home/kavan/.nvm/nvm.sh && cd /home/kavan/Projects/watchtower && …'`. Touched paths **`kavan:kavan`**. **`nvb dist && npm install -g ./dist`** only as **`kavan`**.

## When done

Reply in **this tmux pane** with: branch, files touched, tests run, operator MSP-03 trial steps. **Do not commit** unless the operator asks.

Suggested commit subject:

```
feat(worker): worker signal emit wakes lane observer on agent stop
```

Start by reading the full brief, then trace **`WorkerEventWriter`** and **`WatchLaneObserver`**.