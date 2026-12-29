# Agent launch — WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02

You are the **Watchtower implementer** for a **reject-level operator dispatch**. The operator’s goal: **`wt watch` must feel automatic** — stuck lanes (blocked + dead tmux, handoff without reviewer, mechanical idle) must **surface attention**, list an **attachable cheap-model observer tmux** on **`wt status`**, and support **policy-gated remedies** — not only JSON lines in a log file.

**Critical product gap (now in the brief):** whenever one agent dispatches another (watch → implementer, watch → reviewer, operator → tmux agent), there must be **downstream pane guardianship** — a durable **dispatch edge** from dispatcher to downstream session, active until outcome or attention, with observations and notifies tied to **`dispatchEdgeId`**. Implement §“Downstream pane guardianship” and assignment **D** in the main brief.

## Your assignment

1. Read **`/home/kavan/Projects/watchtower/AGENTS.md`** and **`docs/development/engineering-and-review-standard.md`** first (Watchtower has **no** `docs/technical/repo-code-quality-acceptance-rules.md` — that file lives in the **Nirvana** monorepo only). Also skim **`docs/spec/architecture/foundation-agent-guardrails.md`** when touching `src/foundation/`.
2. Implement **`docs/agent/briefs/WATCHTOWER-WATCH-OBSERVER-OPERATOR-AUTOMATION-02.md`** end-to-end in **`/home/kavan/Projects/watchtower`** on branch **`main`** (or a feature branch if you prefer — tell the operator).
3. This extends **`WATCH-LANE-OBSERVER-01`** (already merged). Do **not** rip out 01; add **02** capabilities behind **`WATCH_OBSERVER_*`** config (with **`WATCH_OBSERVE_*` aliases**).

## Non-negotiable deliverables (check every box before handoff)

- **`WATCH_OBSERVER_MODEL`** (+ effort, CLI adapter) fully controls the cheap model path — not Claude-only.
- **Observer tmux session** `${TMUX_PREFIX}-observe-${LANE_SLUG}-${osUser}` on the **watching account** (`kavan`), launched like implementer sessions (worker via `sudo` when osUser differs).
- **`wt status`** lists **`role: observer`** with **PRESENT** and correct **`tmux attach`** hint.
- **Lifecycle rules** (`LIFECYCLE_*`): **`blocked` + stale / dead session** must **not** show as benign **`ok`**.
- **`WATCH_OBSERVER_NOTIFY`**: at minimum **`watch-operator-attention.jsonl`** + `WATCH_OPERATOR_ATTENTION` line; optional **`escalate`** behind flag.
- **`WATCH_OBSERVER_REMEDY_REVIEW_RETRY`**: idempotent re-run of review-launch when enabled.
- Specs + v1 §11.4 + operator-quick-start + briefs README updated.
- Run **`nvb build`** and targeted **`nvb test --spec`** for touched areas; **`nvb dist`** if runtime catalog bytes change.

## Hard rejects

- No auto **`dispatch authorize`**; no accepting batches from pane/model; no killing worker sessions.
- No giant helper bags; thin CLI; focused modules under `src/foundation/task/watch/observe/` and status capsules.
- Extensionless imports; PascalCase classes; lowerCamelCase dirs/files.

## When done

Reply in this tmux session with: files touched, test commands run, operator steps to try on Mediora `m1-server-platform` lane, and the suggested commit subject. **Do not commit** unless the operator asks — but leave a clean, reviewable diff.

Start by reading the full brief, then trace `ForegroundWatchMechanicalCycle`, `watchObserveComposition.ts`, and `StatusBatchWorkers.ts`.