/** Undelivered signals and announced outcomes stay owed: over full cards, later signals, restarts, and failed writes. */
import {readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {SignalledLane, signalUuid} from './support/signalJournal.js';

const OUTBOX = 'state/watch-observer-outbox.json';

describe('WatchLaneObserver obligations', () => {
    let lane: SignalledLane;
    beforeEach(() => { lane = new SignalledLane(); });
    afterEach(async () => { await lane.stop(); removeLaneDir(lane.laneDir); });
    const codes = () => lane.observations().flatMap((record) => record.codes);
    const passes = async (count: number) => { for (let turn = 0; turn < count; turn += 1) await lane.pass(); };
    const delivered = () => lane.sent.flatMap((line) => (JSON.parse(line) as {workerSignals: {signalId: string}[]}).workerSignals.map(({signalId}) => signalId));
    const waiting = () => {
        const {through} = JSON.parse(readFileSync(join(lane.laneDir, OUTBOX), 'utf8')) as {through: number};
        return lane.journal().filter(({status, sequence}) => status === 'drained' && sequence > through).length;
    };
    const overdue = () => lane.attention().filter((record) => 'codes' in record && record.codes.includes('SIGNAL_OUTCOME_UNRECORDED')).map(({signalId}) => signalId);

    describe('to the observer agent', () => {
        beforeEach(async () => { lane.settings.WATCH_OBSERVER_MODEL = 'cheap-1'; await lane.pass(); });

        it('delivers every signal exactly once although no card holds them all', async () => {
            lane.agentReady = false;
            const all = Array.from({length: 20}, (_unused, index) => lane.signal('question', {session: `msp-batch-${'x'.repeat(80)}-${index}`}));
            await passes(3);
            await lane.restart();
            lane.agentReady = true;
            await passes(8);
            expect(delivered()).toEqual(all);
            expect(waiting()).toBe(0);
        });

        it('answers and later delivers every one of more signals than any list would hold, and says once that the agent is stuck', async () => {
            lane.agentReady = false;
            const all = Array.from({length: 72}, (_unused, index) => lane.signal('question', {session: `msp-batch-${index}`}));
            await passes(25);
            expect([waiting(), lane.journal().every(({status}) => status === 'drained')]).toEqual([72, true]);
            expect(codes().filter((code) => code === 'OBSERVE_AGENT_BACKLOG').length).toBe(1);
            lane.agentReady = true;
            await passes(16);
            expect(delivered()).toEqual(all);
        }, 60_000);

        it('tells everything again when its note is gone, page by page, and says so once', async () => {
            const all = Array.from({length: 70}, (_unused, index) => lane.signal('question', {session: `msp-batch-${index}`}));
            await passes(16);
            expect(delivered()).toEqual(all);
            for (const lose of [() => { rmSync(join(lane.laneDir, OUTBOX)); }, () => { lane.write(OUTBOX, '{"broken'); }]) {
                await lane.stop();
                lose();
                lane.sent.length = 0;
                const before = codes().length;
                lane.attach();
                await passes(16);
                expect(delivered()).toEqual(all);
                expect(codes().slice(before).filter((code) => code === 'OBSERVE_OUTBOX_REBUILT').length).toBe(1);
            }
        }, 60_000);

        it('delivers a signal that waited when the note was lost before a restart', async () => {
            lane.agentReady = false;
            lane.signal('question');
            await lane.pass();
            expect([lane.journal()[0].status, delivered()]).toEqual(['drained', []]);
            await lane.stop();
            rmSync(join(lane.laneDir, OUTBOX));
            lane.agentReady = true;
            lane.attach();
            await lane.pass();
            expect([delivered(), codes().includes('OBSERVE_OUTBOX_REBUILT')]).toEqual([[signalUuid(0)], true]);
        });

        it('owes the agent nothing that was answered while the lane kept none', async () => {
            lane.settings.WATCH_OBSERVER_AGENT = 'off';
            lane.signal('question');
            await lane.pass();
            lane.settings.WATCH_OBSERVER_AGENT = 'on';
            lane.signal('blocked');
            await passes(2);
            expect([delivered(), codes().includes('OBSERVE_OUTBOX_REBUILT')]).toEqual([[signalUuid(1)], false]);
        });

        it('fits its card into a small window', async () => {
            lane.room = 480;
            const all = [lane.signal('question'), lane.signal('blocked')];
            await passes(3);
            expect(delivered()).toEqual(all);
            expect(lane.sent.every((line) => line.length <= 480)).toBeTrue();
        });

        it('names a missing outcome on the card for as long as it is missing', async () => {
            const owed = () => (JSON.parse(lane.sent.at(-1) ?? '{}') as {owedOutcomes: {signalId: string}[]}).owedOutcomes.map(({signalId}) => signalId);
            lane.signal('outcome-ready');
            await passes(4);
            expect(owed()).toEqual([signalUuid(0)]);
            lane.worker('implementer', 'handoff');
            await passes(2);
            expect(owed()).toEqual([]);
        });

        it('does not take the start of a session for a delivery', async () => {
            lane.sessions = [];
            lane.signal('question');
            lane.advance(10);
            await lane.pass();
            expect([lane.started.length, waiting()]).toEqual([2, 1]);
            await lane.pass();
            expect(delivered()).toEqual([signalUuid(0)]);
        });

        it('rebuilds a damaged list from the journal and says so', async () => {
            lane.agentReady = false;
            lane.signal('question');
            await lane.pass();
            const damage = ['{"broken', '[]', JSON.stringify({schemaVersion: 1, through: '0'}),
                JSON.stringify({schemaVersion: 1, through: null}), JSON.stringify({schemaVersion: 1, through: 0, extra: 1}), JSON.stringify({schemaVersion: 1, through: 9})];
            for (const content of damage) {
                lane.write(OUTBOX, content);
                await lane.restart();
                const before = codes().length;
                await passes(2);
                expect(codes().slice(before).filter((code) => code === 'OBSERVE_OUTBOX_REBUILT').length).withContext(content).toBe(1);
                expect(waiting()).withContext(content).toBe(1);
            }
            lane.agentReady = true;
            await lane.pass();
            expect(delivered()).toEqual([signalUuid(0)]);
        });

        it('does nothing that was queued before the settings changed', async () => {
            lane.agentReady = false;
            lane.signal('question');
            await lane.pass();
            lane.agentReady = true;
            for (const change of [{WATCH_OBSERVER: 'off'}, {WATCH_OBSERVER_MODEL: 'cheap-2', WATCH_OBSERVER: 'on'}]) {
                lane.sessions = [];
                lane.advance(60);
                const started = lane.started.length;
                lane.hold();
                lane.see();
                lane.see();
                await new Promise((resolve) => setTimeout(resolve, 20));
                Object.assign(lane.settings, change);
                lane.settings.WATCH_OBSERVER_AGENT = 'off';
                lane.release();
                await lane.idle();
                expect([lane.started.length, lane.sent.length]).withContext(JSON.stringify(change)).toEqual([started, 0]);
                lane.settings.WATCH_OBSERVER_AGENT = 'on';
            }
        });
    });

    it('stops a look that was under way when the observer was turned off', async () => {
        lane.settings.WATCH_OBSERVER_EVERY = '1';
        await lane.pass();
        const before = lane.lines.length;
        lane.hold();
        lane.sessions = [];
        lane.signal('blocked');
        lane.see();
        lane.settings.WATCH_OBSERVER = 'off';
        lane.release();
        await lane.idle();
        expect([lane.lines.length, lane.journal()[0].status]).toEqual([before, 'pending']);
    });

    it('takes a signal that came before the first pass for no loss', async () => {
        lane.settings.WATCH_OBSERVER_MODEL = 'cheap-1';
        lane.signal('question');
        await passes(3);
        expect([delivered(), codes().includes('OBSERVE_OUTBOX_REBUILT')]).toEqual([[signalUuid(0)], false]);
    });

    it('settles, records, and tells nothing when it is turned off while it looks', async () => {
        await lane.pass();
        const before = lane.lines.length;
        lane.hold();
        lane.signal('question');
        lane.see();
        await new Promise((resolve) => setTimeout(resolve, 50));
        lane.settings.WATCH_OBSERVER = 'off';
        lane.release();
        await lane.idle();
        expect([lane.lines.length, lane.journal()[0].status, lane.attention()]).toEqual([before, 'pending', []]);
        lane.settings.WATCH_OBSERVER = 'on';
        await lane.pass();
        expect([lane.journal()[0].status, lane.attention().length]).toEqual(['drained', 1]);
    });

    it('writes a reminder that could not be written again on every pass, and says once that it could not', async () => {
        lane.signal('outcome-ready');
        await lane.pass();
        lane.remindersFail = true;
        await passes(4);
        expect(overdue()).toEqual([signalUuid(0)]);
        expect(codes().filter((code) => code === 'OBSERVE_REMINDERS_UNSAVED').length).toBe(1);
        lane.remindersFail = false;
        await lane.pass();
        await lane.restart();
        await passes(4);
        expect(overdue()).toEqual([signalUuid(0)]);
    });

    it('is not hidden by what the agent says later, also after a restart', async () => {
        lane.signal('outcome-ready');
        await lane.pass();
        lane.signal('idle');
        lane.signal('question');
        await lane.pass();
        await lane.restart();
        await passes(3);
        expect(overdue()).toEqual([signalUuid(0)]);
    });

    it('warns once and counts on over restarts', async () => {
        lane.settings.WATCH_OBSERVER_SIGNAL_ESCALATE_AFTER = '3';
        lane.signal('outcome-ready');
        await lane.pass();
        for (let turn = 0; turn < 2; turn += 1) { await lane.restart(); await lane.pass(); }
        expect(overdue()).toEqual([]);
        for (let turn = 0; turn < 4; turn += 1) { await lane.restart(); await lane.pass(); }
        expect(overdue()).toEqual([signalUuid(0)]);
    });

    it('keeps the warning owed while it cannot be written', async () => {
        lane.signal('outcome-ready');
        await lane.pass();
        lane.appendFails = true;
        await passes(3);
        expect(overdue()).toEqual([signalUuid(0)]);
        lane.appendFails = false;
        await lane.pass();
        const written = () => readFileSync(join(lane.laneDir, 'reports/watch-observe.jsonl'), 'utf8').split('\n')
            .filter((line) => line.includes('SIGNAL_OUTCOME_UNRECORDED') && line.includes('"attention"')).length;
        expect(written()).toBe(1);
        await lane.restart();
        await passes(3);
        expect([written(), overdue().length]).toEqual([1, 1]);
    });
});
