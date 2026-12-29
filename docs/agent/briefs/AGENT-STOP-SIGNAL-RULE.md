# Agent stop signal rule (mandatory for lane workers)

Every **implementer**, **reviewer**, or **coordinator-worker** agent dispatched through **`wt`** lane automation (tmux launch prompts, packaged `workerLaunchCommand`, or equivalent) must:

1. Record **governing lifecycle outcomes** with **`wt worker event append`** when applicable (`handoff`, `blocked`, `accept`, `reject`).
2. Run **`wt worker signal emit`** whenever the agent **stops** for any reason — including idle between turns, blocked waiting on human, open questions, outcome ready but not yet journaled, review complete but not yet accepted, or operator interrupt.

Signals wake the **lane observer** (mechanical watch observe stage). They are **not** substitutes for durable worker events.

Normative implementation: **`WATCHTOWER-WATCH-OBSERVER-WORKER-SIGNAL-03`**.

Example:

```sh
wt worker signal emit \
  --workspace='<laneDir>' \
  --lane=<laneUuid> \
  --role=implementer \
  --batch=MSP-03 \
  --session=<tmuxSession> \
  --reason=question \
  --message='Need dispatch authorize for MSP-04' \
  --json
```

Future agent briefs must include this rule in **When done** / **Hard rejects** sections.