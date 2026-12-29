/** No signal, warning, or card is lost to a failed write, a restart, a damaged journal, or a slow look. */
import {rmSync, writeFileSync} from 'node:fs';
import {removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {SignalledLane, signalUuid} from './support/signalJournal.js';

describe('WatchLaneObserver signal durability', () => {
    let lane: SignalledLane;
    beforeEach(() => { lane = new SignalledLane(); });
    afterEach(async () => { lane.release(); await lane.stop(); removeLaneDir(lane.laneDir); });

    it('keeps a signal pending while its observation cannot be written, and tells the operator once', async () => {
        await lane.pass();
        lane.signal('question', {message: 'Which port?'});
        lane.appendFails = true;
        await lane.pass();
        await lane.pass();
        expect([lane.journal()[0].status, lane.attention().length]).toEqual(['pending', 1]);
        lane.appendFails = false;
        await lane.pass();
        expect([lane.journal()[0].status, lane.attention().length]).toEqual(['drained', 1]);
    });

    it('still warns about a missing outcome when the watcher restarted after the signal was settled', async () => {
        lane.signal('outcome-ready');
        await lane.pass();
        expect([lane.journal()[0].status, lane.attention().length]).toEqual(['drained', 0]);
        await lane.restart();
        for (let turn = 0; turn < 4; turn += 1) await lane.pass();
        expect(lane.attention()).toEqual([jasmine.objectContaining({signalId: signalUuid(0), codes: ['SIGNAL_OUTCOME_UNRECORDED']})]);
    });

    it('expects nothing after a restart when the outcome was recorded meanwhile', async () => {
        lane.signal('outcome-ready');
        await lane.pass();
        await lane.stop();
        lane.worker('implementer', 'handoff');
        lane.attach();
        for (let turn = 0; turn < 4; turn += 1) await lane.pass();
        expect(lane.attention()).toEqual([]);
    });

    it('delivers a card after a restart when a dialog had blocked it, and only once', async () => {
        lane.settings.WATCH_OBSERVER_MODEL = 'cheap-1';
        await lane.pass();
        lane.agentReady = false;
        lane.signal('question', {message: 'Which port?'});
        await lane.pass();
        expect([lane.journal()[0].status, lane.sent]).toEqual(['drained', []]);
        await lane.restart();
        lane.agentReady = true;
        await lane.pass();
        await lane.restart();
        await lane.pass();
        expect(lane.sent.filter((line) => line.includes(signalUuid(0))).length).toBe(1);
    });

    it('reports a journal that lost records or is gone although the cursor counts them', async () => {
        lane.signal('idle');
        await lane.pass();
        lane.cursor(3, 0);
        await lane.pass();
        expect(lane.answers().at(-1)?.codes).toEqual(['OBSERVE_SIGNALS_UNAVAILABLE']);
        lane.cursor(1, 0);
        await lane.pass();
        const before = lane.answers().length;
        rmSync(lane.journalPath);
        await lane.pass();
        expect(lane.answers().slice(before).map(({codes}) => codes)).toEqual([['OBSERVE_SIGNALS_UNAVAILABLE']]);
        writeFileSync(lane.journalPath, '');
    });

    it('answers a signal and stays bounded when every look is slower than the poll', async () => {
        await lane.pass();
        lane.hold();
        lane.settings.WATCH_OBSERVER_EVERY = '1';
        for (let turn = 0; turn < 50; turn += 1) lane.see();
        lane.signal('question');
        lane.see();
        lane.release();
        await lane.idle();
        expect([lane.journal()[0].status, lane.attention().length]).toEqual(['drained', 1]);
        expect(lane.observations().filter(({trigger}) => trigger === 'heartbeat').length).toBeLessThanOrEqual(2);
    });

    it('looks at a launch that an overtaken pass reported', async () => {
        lane.hold();
        lane.see();
        lane.observing.afterPass({at: lane.clock.now().toISOString(), inFlight: ['MSP-01'], launched: 'MSP-01', reviews: []});
        lane.see();
        lane.release();
        await lane.idle();
        expect(lane.observations().filter(({trigger}) => trigger === 'post-dispatch').length).toBeGreaterThan(0);
    });
});
