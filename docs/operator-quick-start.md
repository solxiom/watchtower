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

Confirm `cliVersion`, `runtimeVersion`, and `knowledgeVersion` are present.
Use the reported `runtimeVersion` (currently `0.1.5` for the packaged runtime) in
the `--runtime=` flag below — it must match `dist/runtime/manifest.json` after
`nvb dist`.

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
  --runtime=0.1.5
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

Before relying on this in a Mediora lane (gate G0), confirm that:

- the installed `wt` contains this recovery; the lane's runtime pin needs no change;
- `wt watch` runs as the account that owns the lane and the tmux server; and
- that account can run `sudo -n -u <osUser> true` for each routed account.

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
For an existing lane, first stage the packaged 0.1.5 runtime and compatible
knowledge manifest using the first-init procedure above (an accepted pack supports
`wt init … --runtime=0.1.5 --dry-run`). Then preview `wt upgrade --lane=<slug>
--to=0.1.5` and apply with `--apply` to receive the dispatch footer.
