/** A push that was given up stays reported until Git proves it. */
import {appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ObservedLane} from '../watchObserve/support/observedLane.js';
import {AdvanceLane} from './support/advanceLane.js';

describe('publication that needs a person', () => {
    it('stays reported over empty passes and a restart, and ends when somebody pushed the commit', async () => {
        const lane = new AdvanceLane();
        const {git, root} = {git: (...args: string[]) => lane.accept.lane.git(...args), root: lane.accept.lane.root};
        try {
            const url = git('remote', 'get-url', 'shared').trim();
            git('remote', 'set-url', 'shared', join(root, 'gone.git'));
            lane.settings = {};
            lane.acceptFirst();
            for (let pass = 0; pass < 3; pass += 1) await lane.run();
            const quiet = await lane.run();
            expect([quiet.accepts, quiet.advance?.codes]).toEqual([[], ['LIFECYCLE_ADVANCE_PUBLISH_STUCK']]);
            const restarted = await lane.advance().prepare({polled: true, accepts: [], ready: lane.ready()});
            expect(restarted.report?.publication?.batchId).toBe('B1');
            git('remote', 'set-url', 'shared', url);
            git('push', '-q', 'shared', 'main');
            expect((await lane.run()).advance?.codes ?? []).toEqual([]);
        } finally {
            lane.remove();
        }
    });

    it('is no less open while its record cannot be read, and an invalid record is no proof either', async () => {
        const lane = new AdvanceLane();
        const {git, root} = {git: (...args: string[]) => lane.accept.lane.git(...args), root: lane.accept.lane.root};
        try {
            git('remote', 'set-url', 'shared', join(root, 'gone.git'));
            lane.settings = {};
            lane.acceptFirst();
            for (let pass = 0; pass < 3; pass += 1) await lane.run();
            const stage = lane.advance();
            const prepare = async () => (await stage.prepare({polled: true, accepts: [], ready: lane.ready()})).report;
            expect((await prepare())?.codes).toEqual(['LIFECYCLE_ADVANCE_PUBLISH_STUCK']);
            const journal = join(lane.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl');
            const kept = readFileSync(journal, 'utf8');
            const [event] = kept.trimEnd().split('\n').map((line) => JSON.parse(line) as {type: string; payload: object}).filter(({type}) => type === 'publication-partial');
            const damage = ['{"broken\n', `${JSON.stringify({...event, payload: {batchId: 'B1', pending: []}})}\n`,
                `${JSON.stringify({...event, payload: {batchId: 'B1', pending: [{repositoryId: 7}]}})}\n`];
            for (const line of damage) {
                appendFileSync(journal, line);
                const report = await prepare();
                expect([report?.publication?.batchId, report?.codes]).withContext(line)
                    .toEqual(['B1', ['LIFECYCLE_ADVANCE_PUBLISH_STUCK', 'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN']]);
                writeFileSync(journal, kept);
            }
            expect((await prepare())?.codes).toEqual(['LIFECYCLE_ADVANCE_PUBLISH_STUCK']);
            // Gone, not a file, or not readable: the acceptance and Git still say what is open, also to a new watcher.
            const losses = [() => { rmSync(journal); }, () => { rmSync(journal); mkdirSync(journal); }, () => { chmodSync(journal, 0); }];
            for (const lose of losses) {
                lose();
                const reports = [await prepare(), (await lane.advance().prepare({polled: true, accepts: [], ready: lane.ready()})).report];
                for (const report of reports) {
                    expect([report?.publication?.batchId, report?.codes]).withContext(String(lose))
                        .toEqual(['B1', ['LIFECYCLE_ADVANCE_PUBLISH_STUCK', 'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN']]);
                }
                rmSync(journal, {recursive: true, force: true});
                writeFileSync(journal, kept);
            }
        } finally {
            lane.remove();
        }
    });

    it('needs no record on a lane whose accepted commits are all published', async () => {
        const lane = new AdvanceLane();
        try {
            lane.settings = {};
            lane.acceptFirst();
            await lane.run();
            rmSync(join(lane.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'));
            expect((await lane.advance().prepare({polled: true, accepts: [], ready: lane.ready()})).report).toBeNull();
        } finally {
            lane.remove();
        }
    });

    it('is recorded later when the report file could not be written, without a second alarm', async () => {
        const lane = new ObservedLane();
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        const advance = {
            outcome: 'off' as const, batchId: null, codes: ['LIFECYCLE_ADVANCE_PUBLISH_STUCK' as const], reason: 'GIT_PUSH_PARTIAL', detail: null,
            paused: null, authorization: null, routes: null, warnings: [],
            publication: {batchId: 'B1', status: 'publication-escalated' as const, reason: 'GIT_PUSH_PARTIAL', detail: null, passes: 3}
        };
        const pass = async () => {
            observer.afterPass({at: lane.clock.now().toISOString(), inFlight: [], launched: null, reviews: [], advance} as never);
            await observer.idle();
        };
        lane.appendFails = true;
        await pass();
        await pass();
        lane.appendFails = false;
        await pass();
        await pass();
        await stop();
        expect(lane.observations().filter(({trigger}) => trigger === 'advance').map(({codes}) => codes.includes('OBSERVE_JOURNAL_FAILED'))).toEqual([true, true, false]);
        expect(lane.attention().length).toBe(1);
    });
});
