/**
 * The packaged `dispatch-worker` operation: the exact command it may become,
 * what each tmux observation means, and one real launch on a private socket.
 */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir, userInfo} from 'node:os';
import {join} from 'node:path';
import type {LeafInvocationResult} from '../../../src/contracts/leafRuntime.js';
import {compileSchemaValidator} from '../../../src/foundation/task/runtime/laneTaskSchemaValidation.js';
import {isWorkerLaunchRequest, workerSessionArguments, type ReviewerLaunchRequest, type WorkerLaunchRequest} from '../../../runtime-nvb/handlers/tmux/workerLaunchCommand.js';
import {launchWorker} from '../../../runtime-nvb/handlers/tmux/workerLaunchTask.js';

const REQUEST: WorkerLaunchRequest = {
    schemaVersion: 1, operation: 'dispatch-worker', batchId: 'MSP-01', session: 'msp-batch-MSP-01', osUser: 'worker',
    cliAdapterId: 'codex-cli', model: 'gpt-5.6-luna', effort: 'medium', checkout: '/work/repo', workBrief: '/work/repo/pack/MSP-01.md'
};
const PROMPT = 'Implement Watchtower work batch MSP-01. Read the work brief at /work/repo/pack/MSP-01.md first and follow it exactly.';
const schema = (name: string) => compileSchemaValidator(
    JSON.parse(readFileSync(join(process.cwd(), 'runtime-nvb', 'schemas', name), 'utf8')) as Record<string, unknown>);

const done: LeafInvocationResult = {outcome: 'completed', leafId: 'tmux.command', exitCode: 0, stdout: '', stderr: ''};
const failed = (exitCode: number | null, stderr: string): LeafInvocationResult => ({
    outcome: 'failed', leafId: 'tmux.command', reason: 'LEAF_EXECUTION_FAILED', exitCode, signal: null, diagnostic: '', stdout: '', stderr
});

function scripted(...results: readonly LeafInvocationResult[]) {
    const calls: (readonly string[])[] = [];
    const tmux = async (args: readonly string[]): Promise<LeafInvocationResult> => {
        calls.push(args);
        return results[calls.length - 1] ?? done;
    };
    return {calls, launch: () => launchWorker(REQUEST, {tmux, currentUser: 'operator', pause: async () => undefined})};
}

describe('dispatch-worker command', () => {
    it('runs a Codex worker as another account without a password prompt', () => {
        expect(workerSessionArguments(REQUEST, 'operator')).toEqual([
            'new-session', '-d', '-s', 'msp-batch-MSP-01', '-c', '/work/repo',
            'sudo', '-n', '-H', '-u', 'worker', '--', 'bash', '-lic', 'cd -- "$1" && shift && exec "$@"', 'wt-worker', '/work/repo',
            'codex', '-m', 'gpt-5.6-luna', '-c', 'model_reasoning_effort="medium"', PROMPT
        ]);
    });

    it('runs a Claude worker as the current account without sudo or a permission bypass', () => {
        const args = workerSessionArguments({...REQUEST, osUser: 'operator', cliAdapterId: 'claude-cli', model: 'opus'}, 'operator');
        expect(args.slice(6)).toEqual([
            'bash', '-lic', 'cd -- "$1" && shift && exec "$@"', 'wt-worker', '/work/repo',
            'claude', '--model', 'opus', '--effort', 'medium', PROMPT
        ]);
    });

    it('provides a concrete event footer for the dispatched lane and session', () => {
        const args = workerSessionArguments(REQUEST, 'operator', {
            laneDir: '/work/home/.watchtower/lanes/msp', laneId: '11111111-1111-4111-8111-111111111111'
        });
        expect(args.at(-1)).toContain('Run wt commands as the lane-owning account operator.');
        expect(args.at(-1)).toContain('When finished, record exactly one outcome using');
        expect(args.at(-1)).toContain("wt worker event append --workspace='/work/home/.watchtower/lanes/msp' --lane=11111111-1111-4111-8111-111111111111 --role=implementer --batch=MSP-01 --session=msp-batch-MSP-01 --type=handoff --json");
        expect(args.at(-1)).toContain('If blocked, use the same command with --type=blocked instead.');
    });

    it('tells both roles to signal whenever they stop, beside recording the outcome', () => {
        const lane = {laneDir: '/work/home/.watchtower/lanes/msp', laneId: '11111111-1111-4111-8111-111111111111'};
        const {workBrief, ...session} = REQUEST;
        const reviewer: ReviewerLaunchRequest = {...session, operation: 'dispatch-reviewer', reviewBrief: workBrief, session: 'msp-review-MSP-01'};
        for (const [request, role, ready] of [[REQUEST, 'implementer', 'outcome-ready'], [reviewer, 'reviewer', 'review-done']] as const) {
            const prompt = workerSessionArguments(request, 'operator', lane).at(-1) ?? '';
            const target = `--workspace='${lane.laneDir}' --lane=${lane.laneId} --role=${role} --batch=MSP-01 --session=${request.session}`;
            expect(prompt).toContain(`wt worker event append ${target} --type=`);
            expect(prompt).toContain(`wt worker signal emit ${target} --reason=idle --json.`);
            expect(prompt).toContain("--reason=blocked or --reason=question with --message='<one line>'");
            expect(prompt).toContain(`--reason=${ready} while your outcome is not recorded.`);
        }
    });

    it('accepts exactly what its schema accepts', () => {
        const input = schema('tmuxEffectInput.schema.json');
        const invalid: readonly Record<string, unknown>[] = [
            {session: 'a.b'}, {session: 'a:b'}, {session: '-x'}, {batchId: 'a b'}, {osUser: 'root'}, {osUser: '-i'},
            {model: '--yolo'}, {model: 'a"b'}, {effort: 'max;'}, {cliAdapterId: 'sh'}, {checkout: 'relative'},
            {checkout: '/w/#(touch x)'}, {checkout: '/w/$(id)'}, {workBrief: '/w/a;'}, {workBrief: '/w/a\nb'}, {command: 'sh'}
        ];
        expect([isWorkerLaunchRequest(REQUEST), input?.validate(REQUEST)]).toEqual([true, true]);
        for (const override of invalid) {
            const value = {...REQUEST, ...override};
            expect([isWorkerLaunchRequest(value), input?.validate(value)]).withContext(JSON.stringify(override)).toEqual([false, false]);
        }
    });

    it('ships a declared default the runner can validate', () => {
        const catalog = JSON.parse(readFileSync(join(process.cwd(), 'runtime-nvb', 'catalog', 'capabilities', 'tmuxEffect.catalog.json'), 'utf8')) as {
            tasks: Record<string, {handle: {args: unknown[]}}>;
        };
        expect(schema('tmuxEffectInput.schema.json')?.validate(catalog.tasks['wt:tmux:effect'].handle.args[0])).toBeTrue();
    });
});

describe('dispatch-worker outcome', () => {
    it('reports applied only after the exact session survives the settle window', async () => {
        const run = scripted();
        const result = await run.launch();
        expect(result).toEqual(jasmine.objectContaining({applied: true, changed: ['MSP-01'], warnings: []}));
        expect(schema('tmuxEffectResult.schema.json')?.validate(result)).toBeTrue();
        expect(run.calls.slice(1)).toEqual(Array.from({length: 5}, () => ['has-session', '-t', '=msp-batch-MSP-01']));
    });

    it('reports not applied when tmux refuses the session or the worker ends', async () => {
        const duplicate = await scripted(failed(1, 'duplicate session: msp-batch-MSP-01\n')).launch();
        expect([duplicate.applied, duplicate.warnings]).toEqual([false, ['WORKER_SESSION_NOT_CREATED: duplicate session: msp-batch-MSP-01']]);
        const exited = await scripted(done, done, failed(1, "can't find session: msp-batch-MSP-01")).launch();
        expect(exited.applied).toBeFalse();
        expect(exited.warnings[0]).toContain('WORKER_EXITED_DURING_LAUNCH');
        expect(schema('tmuxEffectResult.schema.json')?.validate(exited)).toBeTrue();
    });

    it('throws rather than guess when the launch or liveness is unknown', async () => {
        await expectAsync(scripted(failed(null, '')).launch()).toBeRejectedWithError('WORKER_LAUNCH_UNKNOWN');
        await expectAsync(scripted({outcome: 'cancelled', leafId: 'tmux.command', signal: 'SIGTERM', stdout: '', stderr: ''}).launch())
            .toBeRejectedWithError('WORKER_LAUNCH_CANCELLED');
        await expectAsync(scripted(done, failed(1, 'server exited unexpectedly')).launch()).toBeRejectedWithError('WORKER_LIVENESS_UNKNOWN');
    });
});

describe('dispatch-worker on a real tmux server', () => {
    let root: string;
    beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'wt-tmux-'))); });
    afterEach(() => {
        spawnSync('tmux', ['-S', join(root, 'socket'), 'kill-server']);
        rmSync(root, {recursive: true, force: true});
    });

    /** A private server and home, so neither the operator's sessions nor a real agent is reachable. */
    async function launch(agent: string) {
        const bin = join(root, 'bin');
        mkdirSync(bin, {recursive: true});
        writeFileSync(join(bin, 'codex'), agent, {mode: 0o755});
        writeFileSync(join(root, '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
        const checkout = join(root, 'check out');
        mkdirSync(checkout, {recursive: true});
        return launchWorker({...REQUEST, osUser: userInfo().username, checkout}, {
            currentUser: userInfo().username, pause: () => new Promise((resolve) => { setTimeout(resolve, 300); }),
            tmux: async (args) => {
                const run = spawnSync('tmux', ['-S', join(root, 'socket'), ...args], {encoding: 'utf8', env: {PATH: process.env.PATH, HOME: root}});
                return run.status === 0 ? done : failed(run.status, run.stderr);
            }
        });
    }

    it('starts one worker with intact arguments and refuses a second', async () => {
        if (spawnSync('tmux', ['-V']).status !== 0) { pending('tmux is not installed'); return; }
        const agent = `#!/bin/bash\n{ pwd; printf '%s\\n' "$@"; } >"$HOME/seen"\nexec sleep 60\n`;
        expect((await launch(agent)).applied).toBeTrue();
        expect(readFileSync(join(root, 'seen'), 'utf8').trimEnd().split('\n')).toEqual([
            join(root, 'check out'), '-m', 'gpt-5.6-luna', '-c', 'model_reasoning_effort="medium"', PROMPT
        ]);
        const again = await launch(agent);
        expect([again.applied, again.warnings[0]]).toEqual([false, 'WORKER_SESSION_NOT_CREATED: duplicate session: msp-batch-MSP-01']);
    }, 20_000);

    it('reports a worker that exits at once as not applied', async () => {
        if (spawnSync('tmux', ['-V']).status !== 0) { pending('tmux is not installed'); return; }
        const result = await launch('#!/bin/bash\nexit 127\n');
        expect(result.applied).toBeFalse();
        expect(existsSync(join(root, 'seen'))).toBeFalse();
    }, 20_000);
});
