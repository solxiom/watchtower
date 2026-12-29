/**
 * The production observer wiring over a preflighted lane, its real
 * `lane.config.env`, and a real tmux on a private socket reached through `PATH`.
 * The worker is a script that prints what Codex printed in the MSP-01 incident.
 */
import {spawnSync} from 'node:child_process';
import {appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {join} from 'node:path';
import {WatchPreflight} from '../../src/foundation/task/index.js';
import {StatusProjection} from '../../src/foundation/status/index.js';
import {createWatchLaneObserver} from '../../src/foundation/task/watch/observe/watchObserveComposition.js';
import type {WatchObservation} from '../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {durableEvent} from '../foundation/coordinatorQueue/support/queueFixtures.js';
import {activateWatchIndex, createWatchLaneFixture, type WatchLaneFixture} from '../foundation/support/watchPreflightFixtures.js';

const REFUSED = "The 'configured-model' model is not supported when using Codex with a ChatGPT account.";
const DEADLINE_MS = 20_000;

/** One preflightable lane whose watching account sees only a private tmux server. */
class PrivateTmuxLane {
    readonly fixture: WatchLaneFixture = createWatchLaneFixture();
    private readonly bin = join(this.fixture.fixture.root, 'bin');

    constructor() {
        mkdirSync(this.bin, {recursive: true});
        // As `wt init` leaves it; the fixture's own directory follows the umask.
        chmodSync(this.fixture.laneDir, 0o700);
        writeFileSync(join(this.bin, 'tmux'), `#!/bin/sh\nexec /usr/bin/tmux -S '${join(this.bin, 'sock')}' "$@"\n`, {mode: 0o755});
    }

    tmux(...args: readonly string[]) { return spawnSync(join(this.bin, 'tmux'), args, {encoding: 'utf8'}); }

    remove(): void { this.tmux('kill-server'); this.fixture.remove(); }

    configure(model: string): void {
        const {laneDir} = this.fixture;
        appendFileSync(join(laneDir, 'lane.config.env'), 'WATCH_OBSERVE="on"\nWATCH_OBSERVE_DELAY_SEC="1"\n');
        mkdirSync(join(laneDir, 'coordinator'), {recursive: true});
        writeFileSync(join(laneDir, 'coordinator', 'worker-routes.json'), JSON.stringify({schemaVersion: 1, routes: [
            {batchId: 'MSP-01', endpointId: 'ep', osUser: 'worker', cliAdapterId: 'codex-cli', model, effort: 'medium'}
        ]}), {mode: 0o600});
    }

    /** The second session's name extends the first, which proves that the target is exact. */
    startWorker(text: string): void {
        const prefix = this.prefix();
        for (const [name, pane] of [[`${prefix}-batch-MSP-01`, text], [`${prefix}-batch-MSP-010`, 'another worker']]) {
            const started = this.tmux('new-session', '-d', '-s', name, 'sh', '-c', 'printf "%s\\n" "$1"; exec sleep 60', 'worker', pane);
            expect(started.status).withContext(started.stderr).toBe(0);
        }
    }

    /** MSP-02 on 2026-12-29: a reviewer that rejected one handoff is still open when the next arrives. */
    async leaveReviewer(): Promise<string> {
        const {laneDir, runtimeCatalog} = this.fixture;
        const {lane: {laneId}} = await new WatchPreflight({runtimeCatalog}).run({cwd: laneDir});
        const session = `${this.prefix()}-review-MSP-01-reviewer`;
        const journal = join(laneDir, 'state', 'worker-events.jsonl');
        const first = existsSync(journal) ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).length : 0;
        for (const [index, [role, type]] of [['implementer', 'handoff'], ['reviewer', 'reject'], ['implementer', 'handoff']].entries()) {
            appendFileSync(journal, `${JSON.stringify(durableEvent(first + index, type, {
                laneId, payload: {role, batch: 'MSP-01', session: role === 'reviewer' ? session : 'worker'}
            }))}\n`, {mode: 0o600});
        }
        expect(this.tmux('new-session', '-d', '-s', session, 'sh', '-c', 'echo "Review finished."; exec sleep 60').status).toBe(0);
        return session;
    }

    private prefix(): string {
        const config = readFileSync(join(this.fixture.laneDir, 'lane.config.env'), 'utf8');
        return /^TMUX_PREFIX="?([a-z0-9-]+)"?$/mu.exec(config)?.[1] ?? '';
    }

    /** A scripted `claude` that stays open, found first by the login shell of this private home. */
    enableAgent(): void {
        const {root} = this.fixture.fixture;
        appendFileSync(join(this.fixture.laneDir, 'lane.config.env'), 'WATCH_OBSERVER_MODEL="cheap-1"\n');
        writeFileSync(join(this.bin, 'claude'), '#!/bin/sh\nexec sleep 60\n', {mode: 0o755});
        for (const profile of ['.bash_profile', '.bashrc']) writeFileSync(join(root, profile), `export PATH='${this.bin}':/usr/bin:/bin\n`);
    }

    async status() {
        const {fixture: {dataHome}, laneDir} = this.fixture;
        return await new StatusProjection().project({cwd: laneDir, environment: {WATCHTOWER_DATA_HOME: dataHome, PATH: `${this.bin}:/usr/bin:/bin`}});
    }

    /** Observes one launch through the production wiring and returns its record. */
    async observeLaunch(): Promise<WatchObservation> {
        const {laneDir, runtimeCatalog} = this.fixture;
        const preflight = await new WatchPreflight({runtimeCatalog}).run({cwd: laneDir});
        const lines: string[] = [];
        const observer = createWatchLaneObserver(preflight, {path: `${this.bin}:/usr/bin:/bin`, home: this.fixture.fixture.root},
            async () => ({status: 'refused', reason: null}));
        const stop = observer.start({write: (line) => { lines.push(line); }});
        observer.afterPass({at: new Date().toISOString(), inFlight: [], launched: 'MSP-01', reviews: []});
        for (const until = Date.now() + DEADLINE_MS; lines.filter((line) => line.startsWith('WATCH_OBSERVE ')).length < 2 && Date.now() < until;) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await stop();
        expect(readFileSync(join(laneDir, 'reports', 'watch-observe.jsonl'), 'utf8').trimEnd().split('\n'))
            .toEqual(lines.filter((line) => line.startsWith('WATCH_OBSERVE ')).map((line) => line.replace('WATCH_OBSERVE ', '')));
        return JSON.parse(lines[1].replace('WATCH_OBSERVE ', '')) as WatchObservation;
    }
}

describe('lane observer over a real tmux session', () => {
    let lane: PrivateTmuxLane;
    beforeEach(async () => { lane = new PrivateTmuxLane(); await activateWatchIndex(lane.fixture.laneDir); });
    afterEach(() => { lane.remove(); });

    it('reports the MSP-01 incident within one post-dispatch window', async () => {
        lane.configure('configured-model');
        lane.startWorker(REFUSED);
        const record = await lane.observeLaunch();
        expect([record.trigger, record.verdict, record.codes])
            .toEqual(['post-dispatch', 'attention', ['ROUTE_MODEL_PLACEHOLDER', 'PANE_UNSUPPORTED_MODEL']]);
        expect(record.evidenceRefs.pane?.lines).toBeGreaterThan(0);
        expect(lane.tmux('has-session', '-t', `=${record.session ?? ''}`).status).toBe(0);
    }, 60_000);

    it('is satisfied by an active worker on a real model', async () => {
        lane.configure('gpt-5.6-luna');
        lane.startWorker('• Working (3s • esc to interrupt)');
        expect(await lane.observeLaunch()).toEqual(jasmine.objectContaining({verdict: 'ok', codes: []}));
    }, 60_000);

    it('reports a handoff that only a finished reviewer session seems to cover, and leaves that session alone', async () => {
        lane.configure('gpt-5.6-luna');
        const session = await lane.leaveReviewer();
        const {codes, recommendedOperatorSteps: [step]} = await lane.observeLaunch();
        expect([codes, step]).toEqual([['LIFECYCLE_HANDOFF_NO_REVIEWER'], jasmine.stringContaining(`kill-session -t =${session}`)]);
        expect(lane.tmux('has-session', '-t', `=${session}`).status).toBe(0);
    }, 60_000);

    it('keeps an attachable agent that outlives the watcher and that status lists', async () => {
        lane.configure('gpt-5.6-luna');
        lane.enableAgent();
        lane.startWorker('• Working (3s • esc to interrupt)');
        await lane.observeLaunch();
        const {observer} = await lane.status();
        expect<unknown>(observer).toEqual(jasmine.objectContaining({role: 'observer', osUser: userInfo().username, present: true, launch: 'managed'}));
        expect(observer?.phase).not.toBe('unknown');
        expect(lane.tmux('has-session', '-t', `=${observer?.session ?? ''}`).status).toBe(0);
    }, 60_000);
});
