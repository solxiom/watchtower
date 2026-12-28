/**
 * The production observer wiring over a preflighted lane, its real
 * `lane.config.env`, and a real tmux on a private socket reached through `PATH`.
 * The worker is a script that prints what Codex printed in the MSP-01 incident.
 */
import {spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {WatchPreflight} from '../../src/foundation/task/index.js';
import {createWatchLaneObserver} from '../../src/foundation/task/watch/observe/watchObserveComposition.js';
import type {WatchObservation} from '../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {activateWatchIndex, createWatchLaneFixture, type WatchLaneFixture} from '../foundation/support/watchPreflightFixtures.js';

const REFUSED = "The 'configured-model' model is not supported when using Codex with a ChatGPT account.";
const DEADLINE_MS = 20_000;

describe('lane observer over a real tmux session', () => {
    let fixture: WatchLaneFixture;
    let bin: string;
    beforeEach(async () => {
        fixture = createWatchLaneFixture();
        await activateWatchIndex(fixture.laneDir);
        bin = join(fixture.fixture.root, 'bin');
        mkdirSync(bin, {recursive: true});
        writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nexec /usr/bin/tmux -S '${join(bin, 'sock')}' "$@"\n`, {mode: 0o755});
    });
    afterEach(() => { tmux('kill-server'); fixture.remove(); });

    const tmux = (...args: readonly string[]) => spawnSync(join(bin, 'tmux'), args, {encoding: 'utf8'});

    async function smoke(model: string, pane: string): Promise<WatchObservation> {
        const {laneDir, runtimeCatalog} = fixture;
        const config = readFileSync(join(laneDir, 'lane.config.env'), 'utf8');
        const prefix = /^TMUX_PREFIX="?([a-z0-9-]+)"?$/mu.exec(config)?.[1] ?? '';
        appendFileSync(join(laneDir, 'lane.config.env'), 'WATCH_OBSERVE="on"\nWATCH_OBSERVE_DELAY_SEC="1"\n');
        mkdirSync(join(laneDir, 'coordinator'), {recursive: true});
        writeFileSync(join(laneDir, 'coordinator', 'worker-routes.json'), JSON.stringify({schemaVersion: 1, routes: [
            {batchId: 'MSP-01', endpointId: 'ep', osUser: 'worker', cliAdapterId: 'codex-cli', model, effort: 'medium'}
        ]}), {mode: 0o600});
        // A second session whose name extends the first proves that the target is exact.
        for (const [name, text] of [[`${prefix}-batch-MSP-01`, pane], [`${prefix}-batch-MSP-010`, 'another worker']]) {
            const started = tmux('new-session', '-d', '-s', name, 'sh', '-c', 'printf "%s\\n" "$1"; exec sleep 60', 'worker', text);
            expect(started.status).withContext(started.stderr).toBe(0);
        }
        const preflight = await new WatchPreflight({runtimeCatalog}).run({cwd: laneDir});
        const lines: string[] = [];
        const observer = createWatchLaneObserver(preflight, {path: `${bin}:/usr/bin:/bin`, home: fixture.fixture.root});
        const stop = observer.start({write: (line) => { lines.push(line); }});
        observer.afterPass({inFlight: [], launched: 'MSP-01'});
        for (const until = Date.now() + DEADLINE_MS; lines.length < 2 && Date.now() < until;) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await stop();
        expect(readFileSync(join(laneDir, 'reports', 'watch-observe.jsonl'), 'utf8').trimEnd().split('\n'))
            .toEqual(lines.map((line) => line.replace('WATCH_OBSERVE ', '')));
        return JSON.parse(lines[1].replace('WATCH_OBSERVE ', '')) as WatchObservation;
    }

    it('reports the MSP-01 incident within one post-dispatch window', async () => {
        const record = await smoke('configured-model', REFUSED);
        expect([record.trigger, record.verdict, record.codes])
            .toEqual(['post-dispatch', 'attention', ['ROUTE_MODEL_PLACEHOLDER', 'PANE_UNSUPPORTED_MODEL']]);
        expect(record.evidenceRefs.pane?.lines).toBeGreaterThan(0);
        expect(tmux('has-session', '-t', `=${record.session ?? ''}`).status).toBe(0);
    }, 60_000);

    it('is satisfied by an active worker on a real model', async () => {
        const record = await smoke('gpt-5.6-luna', '• Working (3s • esc to interrupt)');
        expect([record.verdict, record.codes]).toEqual(['ok', []]);
    }, 60_000);
});
