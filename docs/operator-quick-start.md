# Watchtower operator quick start

This guide covers **new-lane** operation with the globally installed `wt` CLI.
Copied-template implementation-lane-coordinator lanes are **not** discovered,
imported, or upgraded. Start a fresh lane for each new implementation effort.

## Prerequisites

- Node.js `>=26.4.0` (see `package.json` engines)
- Nirvana ecosystem `1.0.0-alpha` for building from source
- A Git repository that will host the lane control home
- A committed, accepted, sealed implementation pack in that repository

## Install Watchtower

From a built checkout:

```sh
nvb dist
npm install -g ./dist
wt version --json
```

Confirm **`cliVersion`** is **`0.1.7`** and matches `dist/package.json` after `nvb dist`.
`runtimeVersion` / `knowledgeVersion` in `wt version --json` reflect the **newest
staged** copy under `${WATCHTOWER_DATA_HOME}` (often still **0.1.4** until a lane
inits or upgrades with `--runtime=0.1.7`). The packaged targets are in
`dist/runtime/manifest.json` and `dist/knowledge/manifest.json` (**0.1.7** on current
`main`). Use **`0.1.7`** in the `--runtime=` flag below for new inits.

## Prepare the control home

1. Clone or open the repository that owns the implementation pack.
2. Ensure `/.watchtower/` is listed in `.gitignore` (or pass `--update-gitignore` on init).
3. Prepare `scope.json` and `routing.json` paths referenced by init (see your pack's bootstrap docs).

## Create a lane

```sh
wt init <lane-slug> \
  --tmux-prefix=<prefix> \
  --impl-pack=<path-to-pack> \
  --coordinator-routing=<path-to-routing.json> \
  --scope=<path-to-scope.json> \
  --runtime=0.1.7
```

The `--runtime` value must equal the `runtimeVersion` field from `wt version
--json` and from `dist/runtime/manifest.json` in the package you installed.

Use `--dry-run` first to preview files, bindings, and index entries without
writing to the repository.

### First init stages the runtime

`npm install -g` only puts `wt` on `PATH`. The first `wt init` that requests the
packaged `--runtime` version, with or without `--dry-run`, copies that runtime
and its knowledge pack into the Watchtower data home:

```text
${WATCHTOWER_DATA_HOME:-${XDG_DATA_HOME:-~/.local/share}/watchtower}/
  runtimes/0.1.0/
  knowledge/0.1.0/
```

No manual staging step is needed. Staged versions are read-only and are never
overwritten: later inits reuse them, and reinstalling a rebuilt package with the
same version number does not replace them. A `--runtime` version that is neither
packaged nor already staged is refused.

Init refuses unaccepted, unsealed, uncommitted, or critically drifted packs.

## Operate the lane

| Task | Command |
|------|---------|
| List lanes for this repo | `wt list` |
| Pack progress, active batch, worker attach command, health | `wt status --lane=<slug>` |
| Resolved paths and config | `wt config show --lane=<slug>` |
| Validate without repair | `wt doctor --lane=<slug>` |
| Foreground watcher | `wt watch --lane=<slug>` |
| Authorize a watcher dispatch | `wt coordinator dispatch authorize …` ([v1.md §11.4](spec/v1.md)) |
| Preview runtime upgrade | `wt upgrade --lane=<slug>` |
| Install coordinator skill | `wt skill install cursor` |

Run `wt help` or `wt help <command>` for usage details.

## Coordinator workflow

1. Start tmux implementer/reviewer sessions using your pack's dispatch conventions.
2. Use `wt coordinator session --topic="…"` to open a bounded operator session when needed.
3. Inspect ready work with `wt batch ready` and durable events with `wt events tail`.
4. Apply confirmed proposals only through `wt coordinator session apply …` after explicit confirmation.

Semantic accept/reject judgment remains with reviewer agents. Watchtower routes
mechanical work, validates proposals, and executes effects through one bounded
executor.

## Multi-repository lanes

Pass `--scope` with logical repository IDs and local paths. Writable conflicts
require dedicated worktrees unless an explicit unsafe override is documented in
your pack. See [v1.md §7](spec/v1.md) for binding rules.

## Unsupported legacy lanes

Directories created by copying `implementation-lane-coordinator` templates into
`.local/.../coordinator/` are outside Watchtower discovery. Do not attempt to
import them; create a new `wt init` lane instead.

## When a watcher dispatch is stuck

If `WATCH_TICK` shows `WATCHER_DISPATCH_DEFERRED`, read `dispatch.reason` and
`dispatch.detail`. After an interrupted launch (Ctrl-C, a failed `sudo`, a dead
tmux server):

1. Run `tmux list-sessions` as the watching account.
2. If `<TMUX_PREFIX>-batch-<batchId>` is listed, attach to it. Let the worker finish,
   or end the session.
3. If tmux has no server, start one with `tmux new-session -d`. Without an answer
   from tmux the watcher releases nothing.
4. Wait for a pass that reports `WATCH_DISPATCH_RECOVERED`. Passes run at attach and
   every 150 seconds.
5. Check the batch's checkout for work the lost worker left, and fix the cause, for
   example the route in `coordinator/worker-routes.json`.
6. Run `wt coordinator dispatch authorize … --apply`. The next pass launches once.

Do not edit `coordinator/journal/effect-events.jsonl`. All reasons are listed in
[v1.md §11.4](spec/v1.md).

## When a batch is dispatched but its worker is stuck

`dispatched` in `WATCH_TICK` means that the worker's tmux session was alive a few
seconds after launch. The worker can still be waiting at an error, a login, or a model
picker. Turn on the observer to be told. Add this to the lane's `lane.config.env`; a
running `wt watch` that includes the observer picks it up on its next pass:

```sh
WATCH_OBSERVER="on"
# Optional: let a cheap model read panes that the rules cannot judge.
# This sends the redacted pane tail to the model's provider.
WATCH_OBSERVER_MODEL="claude-haiku-5-5"
# With a model, an attachable observer agent also runs in tmux. "off" prevents it.
WATCH_OBSERVER_AGENT="on"
```

`WATCH_OBSERVE` lines then appear at attach, about 20 to 60 seconds after a dispatch,
and every second heartbeat while a batch is in flight. The same records are kept in
`reports/watch-observe.jsonl` in the lane.

| `verdict` | What to do |
|-----------|------------|
| `ok` | Nothing. The worker is active or recorded its outcome. This is not acceptance |
| `attention` | Read `codes` and `summary`, then follow the steps below |
| `unknown` | Attach and look if it repeats |

For `ROUTE_MODEL_PLACEHOLDER` or `PANE_UNSUPPORTED_MODEL`, for example after a route
shipped with `"model": "configured-model"`:

1. As the watching account, run `tmux attach -t =<TMUX_PREFIX>-batch-<batchId>`.
2. If the worker offers it, select a supported model there and let it continue.
   Otherwise start its CLI again in that checkout with a supported model and the same
   work brief.
3. Correct the model in your route file and install it, so later batches start
   correctly: `wt coordinator dispatch routes --lane=<slug> --routes=<path> --apply`.

Correcting the route does not restart the worker. The launch is journaled as verified,
so the watcher never launches that batch again and `dispatch authorize` refuses it. The
same applies to `SESSION_ABSENT`: check the checkout for work the worker left, then
continue the batch by hand.

The observer changes no batch, route, or worker session. All settings and codes are in
[v1.md §11.4](spec/v1.md).

## Make a lane feel automatic

With `WATCH_OBSERVER="on"` and a model set as above, restart `wt watch` once with this
Watchtower version, then check:

1. `wt status` lists the implementer, the reviewer when there is one, and a row with role
   `observer`. Its attach command is printed below the table; run it as the account that
   runs `wt watch`.
2. The `GUARDED` column says `yes` for a session the watcher launched and still guards,
   and `attention` when that launch needs you.
3. Problems arrive as `WATCH_OPERATOR_ATTENTION` lines and in
   `reports/watch-operator-attention.jsonl`. `dispatchEdgeId` names the launch.

| Code | What to do |
|------|------------|
| `LIFECYCLE_BLOCKED_STALE` | Resolve the recorded blocker, then continue or relaunch the worker yourself |
| `LIFECYCLE_DISPATCH_ZOMBIE` | Check the checkout for work the worker left. The watcher never relaunches it |
| `LIFECYCLE_HANDOFF_NO_REVIEWER` | If the record names a leftover reviewer session, close it as described there. Otherwise read `reviewLaunches` in `WATCH_TICK` and correct `coordinator/reviewer-routes.json` |
| `LIFECYCLE_WATCHER_STALE` | The watcher was paused, for example by sleep. Check what happened meanwhile |

Each handoff is reviewed in a new session, and the watcher never closes a finished one.
`WATCH_REVIEW_SESSION_STALE` in `reviewLaunches` lists finished sessions in
`staleSessions`. The new review is already running, so close them when you have read them.

Agents launched by runtime 0.1.6 or later also say when they stop, with `wt worker signal emit`. The
next watch pass looks at that session and reports it with `"source":"worker-signal"`:

| The agent said | What to do |
|----------------|------------|
| `blocked`, `question`, `other` | Read `summary`, attach to `session`, and answer there |
| `outcome-ready`, `handoff-pending`, `review-done` | Nothing at first. After `SIGNAL_OUTCOME_UNRECORDED` with `attention`, have the agent run `wt worker event append` |
| `idle` | Nothing, unless another code needs you |

You can signal for an agent that you started by hand, too:

```sh
wt worker signal emit --workspace=/work/home --lane=my-lane --role=other \
  --session=my-session --reason=question --message='Which port?' --json
```

The lane's own `coordinator/launch-*.sh` copies do not contain this rule. It reaches an
existing lane with `wt upgrade --lane=<slug> --to=0.1.7 --apply`.

### Let the lane start the next batch itself

After a reviewer accepts a batch, `wt watch` can authorize, route, and start the next one.
You still start the first batch yourself. This launches paid agents without asking again.

1. In the lane, complete `coordinator/lane.dispatch-policy.json`: the two committed
   acceptance records and every endpoint that may be used. A lane created before 0.1.7 has
   no such file; the format is in [v1.md §11.4](spec/v1.md), "Lane auto-advance".
2. Say what the words of `model-plan.md` launch in `coordinator/endpoints.json`, or list
   routes in `coordinator/dispatch-routes.json`. Only Codex and Claude routes can start.
3. Start `wt watch` from a shell where `ssh-add -l` lists the key that `git push` needs, and
   check that `git push` asks for nothing. The agent is used from lane runtime 0.1.7 on.
4. Check: `wt lane advance dry-run --lane=<slug>`. It writes nothing.
5. Add `WATCH_LANE_AUTO_ADVANCE="on"` to `lane.config.env`. The next pass uses it.

Stop and continue at any time:

```sh
wt lane advance pause --lane=my-lane --reason='Checking MSP-03 first'
wt lane advance resume --lane=my-lane
```

If the lane stays idle, read `advance` in `WATCH_TICK`; with the observer on, it also arrives
as `WATCH_OPERATOR_ATTENTION`. `WATCH_PUBLISH_INTERACTIVE_BLOCKED` means that the push needs a
key: load it with `ssh-add` into the agent the watcher uses, or push the branch yourself.

If you take over a session, stop its alarms with `wt watch guard ack --edge=<id>`.

Optional settings: `WATCH_OBSERVER_BLOCKED_GRACE_MIN` (default 30) sets how long a blocker
may wait. `WATCH_OBSERVER_REMEDY_REVIEW_RETRY="on"` lets the watcher launch a missing
reviewer again. It needs a lane runtime that can launch reviewers; otherwise the tick
says `WATCH_REVIEW_RUNTIME_UNSUPPORTED`. `WATCH_OBSERVER_NOTIFY="both"` also tries
`wt coordinator escalate`, which refuses unless a coordinator authorized that exact
reason in advance.

## Mediora gate G0 (operator checklist)

Upstream Watchtower work for **`wt watch`** on M1 lanes is **complete on `main`**
(see `docs/agent/briefs/README.md`). Close G0 on the operator machine:

1. Rebuild and install globally **as `kavan`**: `nvb dist` then `npm install -g ./dist`.
2. `wt version --json` — expect **`cliVersion` `0.1.7`**; stage runtime **0.1.7** with
   any `wt init … --runtime=0.1.7 --dry-run` (or lane `wt upgrade --to=0.1.7 --apply`)
   before counting on poll/dispatch catalog bytes from **0.1.7**.
3. On an existing lane, smoke: `wt status --lane=<slug>` and one `wt watch` attach tick
   (dashboard + mechanical `WATCH_TICK`; not full MSP dispatch until Mediora G1).
4. Upgrade lanes pinned below **0.1.7** when you need worker launch footers or the
   latest poll catalog: `wt upgrade --lane=<slug> --to=0.1.7 --apply` after staging.

Before production **`wt watch`** on Mediora, also confirm:

- uncertain-dispatch recovery is in the installed build (section above);
- `wt watch` runs as the account that owns the lane and the tmux server; and
- that account can run `sudo -n -u <osUser> true` for each routed account.

Then proceed to Mediora **G1** (three worktrees + `wt init --dry-run` ×3) per your
pack discipline doc.

## Next reading

- [v1 product specification](spec/v1.md)
- [v1.0.0 release notes](release-notes/v1.0.0.md)
- [coordinator automation spec](spec/coordinator-automation.md)
- [operator session spec](spec/operator-session.md)

### Record a worker outcome

A dispatched implementer receives a footer with its exact lane, batch and session.
Run the supplied invocation once when finishing, using the lane-owning Unix
account (or an already-authorized delegation to it), for example:

```sh
wt worker event append --workspace=/work/home --lane=my-lane --type=handoff \
  --role=implementer --batch=B01 --session=my-lane-batch-B01 --json
```

Use `blocked` for a blocker. Reviewers use `--role=reviewer` and `--type=accept`,
`reject` or `blocked`. An accept must include `--commits='{ "repo": "<full Git hash>" }'`
with one commit for every repository the batch changed. `wt watch` then records the
acceptance and pushes those commits to the remote each branch tracks
([v1.md §11.4](spec/v1.md)). If its `WATCH_TICK` line shows `WATCHER_ACCEPT_DEFERRED`,
read `accepts[].reason`, fix the cause, and append a corrected accept.
The packaged `runtime-nvb/leaves/coordinatorWorkerEvent.sh` takes the same flags
(without `wt worker event append`). It delegates to `wt` on PATH. The imported
legacy `coordinator-worker-event.sh` guide is superseded by this command.
For an existing lane, first stage the packaged 0.1.7 runtime and compatible
knowledge manifest using the first-init procedure above (an accepted pack supports
`wt init … --runtime=0.1.7 --dry-run`). Then preview `wt upgrade --lane=<slug>
--to=0.1.7` and apply with `--apply` to receive the dispatch footer.
