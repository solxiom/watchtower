/** The public `wt lane advance` surface: closed grammar and one handoff. */
import {makeArgMap} from '@nirvana/base/utils/argUtil';
import LaneCommand from '../../src/commands/lane/LaneCommand.js';
import {protectPauseReason} from '../../src/commands/lane/laneArguments.js';
import type {LaneAdvanceRequest} from '../../src/foundation/task/index.js';

async function run(argv: readonly string[]): Promise<readonly LaneAdvanceRequest[]> {
    const requests: LaneAdvanceRequest[] = [];
    const command = new LaneCommand({run: async (_query, request) => { requests.push(request); return {schemaVersion: 1}; }});
    command.args = makeArgMap(protectPauseReason(['lane', ...argv]).slice(1));
    command.originalCwd = '/work';
    await command.run();
    return requests;
}

describe('wt lane advance', () => {
    beforeEach(() => { spyOn(process.stdout, 'write').and.returnValue(true); spyOn(console, 'log'); });

    it('hands each form over once', async () => {
        for (const form of ['resume', 'status', 'dry-run'] as const) {
            expect(await run(['advance', form, '--lane=demo', '--json'])).toEqual([{form}]);
        }
    });

    it('keeps a reason whole, also with equals signs and percent signs', async () => {
        expect(await run(['advance', 'pause', '--reason=wait for A=1, B=2 (50%)', '--json'])).toEqual([{form: 'pause', reason: 'wait for A=1, B=2 (50%)'}]);
    });

    it('refuses anything else before a lane is read', async () => {
        for (const argv of [[], ['advance'], ['advance', 'stop'], ['pause'], ['advance', 'status', 'extra'], ['advance', 'pause'], ['advance', 'pause', '--reason='],
            ['advance', 'pause', '--reason= '], ['advance', 'pause', '--reason=a\nb'], ['advance', 'pause', `--reason=${'x'.repeat(301)}`],
            ['advance', 'resume', '--reason=x'], ['advance', 'status', '--apply'], ['advance', 'status', '--lane']]) {
            await expectAsync(run(argv)).withContext(argv.join(' ')).toBeRejectedWithError(/Invalid arguments/);
        }
    });
});
