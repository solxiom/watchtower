import type {AdvanceReport} from '../../../src/foundation/task/watch/advance/laneAdvanceContracts.js';
import {ObservedLane, settled} from '../watchObserve/support/observedLane.js';

const FAILED: AdvanceReport = {
    outcome: 'held', batchId: 'MSP-02', codes: ['LIFECYCLE_ADVANCE_AUTHORIZE_FAILED'], reason: 'DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID', detail: 'stale',
    paused: null, authorization: null, routes: null, publication: null, warnings: []
};

describe('observer remarks about auto-advance', () => {
    it('asks for a person once per problem, and again after it was solved', async () => {
        const lane = new ObservedLane();
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        const pass = async (advance: AdvanceReport | null) => {
            observer.afterPass({at: lane.clock.now().toISOString(), inFlight: [], launched: null, reviews: [], advance});
            await settled();
        };
        await pass(FAILED);
        await pass(FAILED);
        const [asked] = lane.attention();
        expect(lane.attention().length).toBe(1);
        expect(asked).toEqual(jasmine.objectContaining({batchId: 'MSP-02', codes: ['LIFECYCLE_ADVANCE_AUTHORIZE_FAILED']}));
        expect(asked.event === 'attention' ? asked.summary : '').toContain('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID: stale');
        await pass({...FAILED, reason: 'ADVANCE_POLICY_MISSING'});
        expect(lane.attention().length).toBe(2);
        await pass(null);
        await pass(FAILED);
        expect(lane.attention().length).toBe(3);
        await pass({...FAILED, outcome: 'dispatched', codes: ['LIFECYCLE_ADVANCE_OK'], reason: null, detail: null});
        await stop();
        expect(lane.attention().length).toBe(3);
        expect(lane.observations().filter(({trigger}) => trigger === 'advance').at(-1)).toEqual(jasmine.objectContaining({verdict: 'ok', codes: ['LIFECYCLE_ADVANCE_OK']}));
    });
});
