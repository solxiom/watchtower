/** The observer's escalation goes through the coordinator mutation boundary or nowhere. */
import type {CoordinatorMutationComposition} from '../../src/foundation/lane/coordinator/mutation/index.js';
import {createWatchEscalation} from '../../src/foundation/task/watch/watchEscalation.js';

describe('watch escalation', () => {
    const lane = {controlHome: '/home/x', laneId: 'lane-1'};
    const compose = (resolved: object, applied: object | Error, seen: unknown[] = []) => () => ({
        requestSource: {resolve: (cwd: string, selection: object) => { seen.push([cwd, selection]); return resolved; }},
        authority: {apply: async () => { if (applied instanceof Error) throw applied; return applied; }}
    }) as unknown as CoordinatorMutationComposition;

    it('asks for this lane with the given reason and reports the bounded outcome', async () => {
        const seen: unknown[] = [];
        expect(await createWatchEscalation(lane, compose({ok: true, request: {}}, {ok: true}, seen))('why')).toEqual({status: 'applied', reason: null});
        expect(seen).toEqual([['/home/x', {operation: 'escalate', subject: '', reason: 'why', dryRun: false, workspace: '/home/x', lane: 'lane-1'}]]);
    });

    it('never throws, and does not call an unknown result a refusal', async () => {
        const missing = {ok: false, reason: 'COORDINATOR_MUTATION_AUTHORIZATION_UNAVAILABLE'};
        expect((await createWatchEscalation(lane, compose(missing, {}))('why')).status).toBe('refused');
        const unsure = {ok: false, reason: 'COORDINATOR_MUTATION_EFFECT_UNCERTAIN'};
        expect((await createWatchEscalation(lane, compose({ok: true}, unsure))('why')).status).toBe('uncertain');
        expect(await createWatchEscalation(lane, compose({ok: true}, new Error('x')))('why')).toEqual({status: 'uncertain', reason: 'ERR_INTERNAL'});
    });
});
