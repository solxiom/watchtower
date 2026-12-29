# Implementation brief — close the worker sessions of an accepted batch

**Status:** Not started  
**Task ID:** `WATCHTOWER-WATCH-CLOSE-WORKERS-05`  
**Split from:** [WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md](WATCHTOWER-WATCH-LANE-AUTO-ADVANCE-04.md) §G (2026-12-29)

## Problem

After a batch is accepted, its implementer and reviewer tmux sessions stay open. An operator closes them by hand.
`WATCH_LANE_AUTO_CLOSE_WORKERS` is reserved for this, and only `off` is accepted today.

## Scope

- `WATCH_LANE_AUTO_CLOSE_WORKERS=on` ends the sessions of a batch whose acceptance is verified in the effect journal. The default stays `off`.
- The close is an effect with its own action in the packaged task catalog, run by `EffectExecutor` under the lane lock. Repeating it changes nothing.
- Only sessions that Watchtower launched for exactly that batch and handoff are ended. Their identity (pane, start command, account) is checked under the lock, immediately before the close.
- `wt lane advance pause` also holds closing.

## Never

- Close after a `reject` or `blocked`, while a verdict is missing, or while a launch or publication of the batch is in doubt.
- Close an operator's own session, the observer agent's session, or one that only has a matching name.
- End the tmux server, or let the lane observer close anything.

## Acceptance

- Specs over a real tmux on a private socket: accepted, rejected, renamed, foreign, already closed, and replaced sessions; a verdict that changes before the lock; a restart between the journal phases.
- `docs/spec/v1.md` §11.4 and the runtime version change in the same commit.
