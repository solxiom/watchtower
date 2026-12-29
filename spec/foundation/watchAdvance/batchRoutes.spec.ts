import {planBatchRoutes} from '../../../src/foundation/task/watch/advance/routePlan/batchRoutes.js';
import {readPlannedRow} from '../../../src/foundation/task/watch/advance/routePlan/modelPlanTable.js';
import {ROUTES} from '../watchDispatch/support/watchDispatchFixture.js';
import {AdvanceLane, REVIEWERS} from './support/advanceLane.js';

const route = (batchId: string, osUser: string) => ({batchId, endpointId: `ep-own-${osUser}`, osUser, cliAdapterId: 'claude-cli', model: 'm', effort: 'high'});
const REASON = jasmine.objectContaining({reason: 'ADVANCE_ROUTE_UNPLANNED'});

describe('auto-advance route planning', () => {
    let lane: AdvanceLane;
    beforeEach(() => { lane = new AdvanceLane(); });
    afterEach(() => { lane.remove(); });
    const refusal = (): unknown => { try { planBatchRoutes(lane.laneDir, 'B2'); return null; } catch (error) { return error; } };
    const users = (text: string | null | undefined) =>
        (JSON.parse(text ?? '{"routes":[]}') as {routes: {batchId: string; osUser: string}[]}).routes.map(({batchId, osUser}) => `${batchId}:${osUser}`);

    it('merges beside other batches and never changes an installed route', () => {
        lane.write(ROUTES, {schemaVersion: 1, routes: [route('B1', 'other')]});
        lane.write(REVIEWERS, {schemaVersion: 1, routes: [route('B2', 'chosen')]});
        const {origins, prepared} = planBatchRoutes(lane.laneDir, 'B2');
        expect(origins).toEqual({implementer: 'model-plan', reviewer: 'installed'});
        expect([users(prepared.worker?.text), prepared.reviewer]).toEqual([['B1:other', 'B2:worker'], null]);
    });

    it('prefers the operator document to the plan', () => {
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [route('B2', 'mine')], reviewers: []});
        const {origins, prepared} = planBatchRoutes(lane.laneDir, 'B2');
        expect(origins).toEqual({implementer: 'dispatch-routes', reviewer: 'model-plan'});
        // The first reviewer endpoint is free now, because the implementer is another account.
        expect([users(prepared.worker?.text), users(prepared.reviewer)]).toEqual([['B2:mine'], ['B2:worker']]);
    });

    it('needs no reviewer route when automatic review is off', () => {
        lane.write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: false});
        expect(planBatchRoutes(lane.laneDir, 'B2').origins.reviewer).toBeNull();
    });

    it('refuses a reviewer who would review their own work', () => {
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [], reviewers: [route('B2', 'worker')]});
        expect(refusal()).toEqual(REASON);
    });

    it('refuses to guess what a plan means', () => {
        const plan = lane.read('model-plan.md') ?? '';
        const row = '| `B2` | R2 | `impl-a` | Codex Luna **medium** |';
        const broken = [
            plan.replace(row, ''), plan.replace(row, `${row}\n${row}`), plan.replace(row, row.replace('medium', 'high')), plan.replace(row, row.replace('impl-a', 'cursor')),
            plan.replace('Model / route', 'Route'), `${plan}\n## Implementer routing\n`, plan.replace('## Reviewer', '| a |\n\n## Reviewer')
        ];
        for (const text of broken) {
            lane.write('model-plan.md', text);
            expect(refusal()).withContext(text).toEqual(REASON);
        }
    });

    it('refuses an unusable endpoint or operator document', () => {
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [{...route('B2', 'root')}], reviewers: []});
        expect(refusal()).toEqual(REASON);
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [], reviewers: []});
        lane.write('coordinator/endpoints.json', '{');
        expect(refusal()).toEqual(REASON);
    });

    it('reads every account a cell quotes', () => {
        const plan = '## Reviewer routing\n| Batch | Reviewer account | Model |\n|--|--|--|\n| `B` | `a` or `b` | Luna **high** |\n';
        expect(readPlannedRow(plan, 'reviewer', 'B')).toEqual({accounts: ['a', 'b'], model: 'luna high'});
    });
});
