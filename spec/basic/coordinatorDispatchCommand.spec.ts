/** The public `wt coordinator dispatch` surface: closed grammar, one handoff, typed refusals. */
import {makeArgMap} from '@nirvana/base/utils/argUtil';
import CoordinatorCommand from '../../src/commands/coordinator/CoordinatorCommand.js';
import {WatchtowerError} from '../../src/contracts/index.js';
import {WatchDispatchRefusal, type DispatchCommandRequest} from '../../src/foundation/task/index.js';

const CWD = '/work';
const AUTHORIZE = ['dispatch', 'authorize', '--batch=B1', '--endpoints=ep-1:pool-1,ep-2:pool-2',
    '--index-acceptance=a/index.json', '--projection-acceptance=/abs/projection.json'];

async function run(argv: readonly string[], failure?: unknown): Promise<readonly DispatchCommandRequest[]> {
    const requests: DispatchCommandRequest[] = [];
    const command = new CoordinatorCommand(undefined, undefined, undefined, undefined, undefined, {
        run: async (_query, request) => {
            requests.push(request);
            if (failure !== undefined) throw failure;
            return {schemaVersion: 1};
        }
    });
    command.args = makeArgMap([...argv]);
    command.originalCwd = CWD;
    await command.run();
    return requests;
}

async function codeOf(argv: readonly string[], failure?: unknown): Promise<string> {
    try { await run(argv, failure); } catch (error) { return error instanceof WatchtowerError ? error.code : String(error); }
    return 'none';
}

describe('wt coordinator dispatch', () => {
    it('hands a complete authorize request over once, with absolute paths', async () => {
        expect(await run([...AUTHORIZE, '--routes=routes.json', '--expires-in=8', '--apply', '--json'])).toEqual([{form: 'authorize', request: {
            batchId: 'B1', apply: true, expiresInHours: 8, routesPath: '/work/routes.json',
            endpoints: [{endpointId: 'ep-1', capacityPoolId: 'pool-1'}, {endpointId: 'ep-2', capacityPoolId: 'pool-2'}],
            acceptance: {index: '/work/a/index.json', projection: '/abs/projection.json'}
        }}]);
        expect(await run(['dispatch', 'routes', '--routes=r.json', '--dry-run', '--json']))
            .toEqual([{form: 'routes', request: {routesPath: '/work/r.json', apply: false}}]);
        expect(await run(['coordinator', 'dispatch', 'subjects', '--json'])).toEqual([{form: 'subjects'}]);
    });

    it('refuses an incomplete, ambiguous, or foreign option set before any lane read', async () => {
        const invalid = [
            ['dispatch'], ['dispatch', 'launch'], ['dispatch', 'subjects', 'extra'], ['dispatch', 'subjects', '--apply'],
            AUTHORIZE, [...AUTHORIZE, '--apply', '--dry-run'], [...AUTHORIZE, '--apply', '--reason=x'], ['dispatch', 'routes', '--apply'],
            ...AUTHORIZE.slice(2).map((flag) => [...AUTHORIZE.filter((item) => item !== flag), '--apply']),
            ...['ep-1', 'ep-1:', ':p', 'ep-1:p:q', 'ep-1:p,ep-1:q', 'ep-1:p,'].map((value) =>
                [...AUTHORIZE.filter((item) => !item.startsWith('--endpoints')), `--endpoints=${value}`, '--apply']),
            ...['0', '169', '1.5', 'x'].map((value) => [...AUTHORIZE, `--expires-in=${value}`, '--apply'])
        ];
        for (const argv of invalid) expect(await codeOf(argv)).withContext(argv.join(' ')).toBe('ERR_INVALID_ARGUMENT');
    });

    it('maps each refusal to one error and keeps its reason code', async () => {
        const cases = [
            ['DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING', 'ERR_MISSING_DEPENDENCY'], ['DISPATCH_AUTHORIZE_PATH_UNSAFE', 'ERR_UNSAFE_MUTATION'],
            ['DISPATCH_AUTHORIZE_LANE_LOCKED', 'ERR_LOCK_CONFLICT'], ['WATCH_DISPATCH_ROUTE_INVALID', 'ERR_PARSE_FAILURE'],
            ['PROPOSAL_CLAIM_CONFLICT', 'ERR_STALE_PROPOSAL']
        ];
        for (const [reason, code] of cases) {
            const failure = new WatchDispatchRefusal(reason, `line\n${'x'.repeat(400)}`);
            expect(await codeOf([...AUTHORIZE, '--apply'], failure)).withContext(reason).toBe(code);
            await expectAsync(run([...AUTHORIZE, '--apply'], failure)).toBeRejectedWithError(new RegExp(reason, 'u'));
        }
    });
});
