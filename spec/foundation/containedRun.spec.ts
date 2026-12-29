/** A contained run leaves no process, however it ended, or says that it did. The control groups are real. */
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ProcessContainmentError} from '../../src/contracts/taskRuntime.js';
import {ContainedRun} from '../../src/foundation/runtime/leaf/ContainedRun.js';
import {NirvanaProcessInvoker} from '../../src/foundation/runtime/leaf/NirvanaProcessInvoker.js';

const STUBBORN = `trap "" TERM; echo $$ >> pids; timeout 60 sh -c 'trap "" TERM; echo $$ >> pids; sleep 60 & echo $! >> pids; wait'`;
/** Forked twice into a session of its own: neither a child, nor in the group, nor in the session of the run. */
const ESCAPED = `(setsid sh -c 'echo $$ >> pids; sleep 1; touch marker' escaped </dev/null >/dev/null 2>&1 &)`;

describe('contained run', () => {
    let cwd: string;
    beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), 'wt-session-')); });
    afterEach(() => { rmSync(cwd, {recursive: true}); });
    const invoke = (script: string, cancellation?: AbortSignal) => new NirvanaProcessInvoker().invoke({
        executable: '/bin/sh', args: ['-c', script], cwd, environment: {PATH: process.env.PATH ?? ''}, killSignal: 'SIGTERM', withoutTerminal: true, contained: true, cancellation
    });
    /** Clears its environment, so nothing but the kernel's group still names it. */
    const cleared = `(setsid env -i PATH=/usr/bin:/bin sh -c 'echo $$ >> pids; sleep 1; touch marker' </dev/null >/dev/null 2>&1 &)`;
    const pids = () => readFileSync(join(cwd, 'pids'), 'utf8').trim().split('\n');

    it('returns only after every descendant ended, also one that ignores SIGTERM in its own process group', async () => {
        const outcome = await invoke(STUBBORN, AbortSignal.timeout(500));
        expect([outcome.disposition, pids().length]).toEqual(['cancelled', 3]);
        for (const pid of pids()) expect(existsSync(`/proc/${pid}`)).withContext(pid).toBeFalse();
    }, 20_000);

    it('ends a descendant that left the session, lost its parent, and cleared its environment', async () => {
        for (const script of [ESCAPED, cleared]) {
            const outcome = await invoke(`${script}; sleep 5`, AbortSignal.timeout(200));
            expect(outcome.disposition).toBe('cancelled');
            await delay(1_300);
            expect(existsSync(join(cwd, 'marker'))).withContext(script).toBeFalse();
        }
        expect(pids().length).toBe(2);
    }, 20_000);

    it('ends what a run left behind, whether it failed or succeeded', async () => {
        for (const code of [1, 0]) {
            expect((await invoke(`${ESCAPED}; ${cleared}; sleep 0.2; exit ${code}`)).exitCode).toBe(code);
            await delay(1_300);
            expect(existsSync(join(cwd, 'marker'))).withContext(`exit ${code}`).toBeFalse();
        }
        expect(pids().length).toBe(4);
    }, 20_000);

    it('hands over the output and leaves no group behind', async () => {
        const groups = () => readdirSync(join('/sys/fs/cgroup', readFileSync('/proc/self/cgroup', 'utf8').trim().slice('0::'.length))).filter((name) => name.startsWith('wt-run-'));
        const before = groups();
        expect((await invoke('echo out; echo err >&2; exit 3'))).toEqual(jasmine.objectContaining({ended: true, disposition: 'exited', exitCode: 3, stdout: 'out\n', stderr: 'err\n'}));
        expect(groups().filter((name) => !before.includes(name))).toEqual([]);
    });

    it('rejects when the group does not become empty', async () => {
        // A plain directory in place of the kernel's: it never reports that the group is empty.
        const own = readFileSync('/proc/self/cgroup', 'utf8').trim().slice('0::'.length);
        mkdirSync(join(cwd, own), {recursive: true});
        expect(ContainedRun.open({termGraceMs: 30, killGraceMs: 30, settleMs: 100}, cwd)).toBeNull();
        const run = ContainedRun.open({termGraceMs: 30, killGraceMs: 30, settleMs: 100});
        spyOn(run as unknown as {isEmpty(): boolean}, 'isEmpty').and.returnValue(false);
        await expectAsync(run!.settle(Promise.resolve(), undefined)).toBeRejectedWithError(ProcessContainmentError);
    });

    it('takes no refused kill, unreadable group, or failed join for the end of a run', async () => {
        const limits = {termGraceMs: 30, killGraceMs: 30, settleMs: 100};
        // Never empty, and `cgroup.kill` cannot be written: a directory has its name.
        const stuck = join(cwd, 'stuck');
        mkdirSync(join(stuck, 'cgroup.kill'), {recursive: true});
        writeFileSync(join(stuck, 'cgroup.events'), 'populated 1\n');
        writeFileSync(join(stuck, 'cgroup.procs'), '');
        // The join writes a 0 into this plain file, as the kernel lists a member of another pid namespace.
        const kill = spyOn(process, 'kill');
        const open = spyOn(ContainedRun, 'open');
        for (const group of [stuck, '/dev/null']) {
            const run = Object.assign(Object.create(ContainedRun.prototype) as ContainedRun, {group, limits});
            open.and.returnValue(run);
            await expectAsync(invoke('exit 0')).withContext(group).toBeRejectedWithError(ProcessContainmentError);
            await expectAsync(invoke('sleep 0.2', AbortSignal.timeout(20))).withContext(group).toBeRejectedWithError(ProcessContainmentError);
        }
        expect(kill).not.toHaveBeenCalledWith(0, 'SIGTERM');
    });

    it('starts nothing where a run cannot be contained', async () => {
        spyOn(ContainedRun, 'open').and.returnValue(null);
        expect([(await invoke('echo $$ > pids')).disposition, existsSync(join(cwd, 'pids'))]).toEqual(['unavailable', false]);
    });

    it('starts nothing when it was cancelled before', async () => {
        const outcome = await invoke('echo $$ > pids', AbortSignal.abort());
        expect([outcome.disposition, existsSync(join(cwd, 'pids'))]).toEqual(['cancelled', false]);
    });
});
