/**
 * Runs one command in a control group of its own, so that the kernel, not a search
 * for processes, says what belongs to it and when nothing of it is left.
 *
 * `NIRVANA_API_GAP`: `cmd.spawn` neither returns the child's pid nor ends its
 * descendants. A push runs as `nvb` → `timeout` → `git` → `ssh` and its hooks, any of
 * which may fork, start a session, or clear its environment. None of that leaves a
 * control group: a child is born into its parent's, `cgroup.kill` ends all members at
 * once, and `cgroup.events` reports when the group is empty. Leaving takes a write to
 * another group's `cgroup.procs`, which only deliberate code of the same account does.
 *
 * It needs cgroup v2 and a group the watching account may divide, as every process
 * under a systemd user manager has. Without that nothing is started.
 */
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ProcessContainmentError} from '../../../contracts/taskRuntime.js';

export interface ContainmentLimits {
    readonly termGraceMs: number;
    readonly killGraceMs: number;
    /** How long the run may take to settle once nothing of it is left. */
    readonly settleMs: number;
}

const ROOT = '/sys/fs/cgroup';
const LIMITS: ContainmentLimits = {termGraceMs: 3_000, killGraceMs: 5_000, settleMs: 5_000};
const POLL_MS = 25;
/** Joins the group before it becomes the command, so the command has no moment outside. */
const JOIN = 'echo 0 > "$0" && exec "$@"';

export class ContainedRun {
    private constructor(private readonly group: string, private readonly limits: ContainmentLimits) {}

    /** `null` when this host lets the account contain nothing. */
    static open(limits: ContainmentLimits = LIMITS, root: string = ROOT): ContainedRun | null {
        try {
            const own = /^0::(\/.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
            if (own === undefined) return null;
            const group = join(root, own, `wt-run-${randomUUID()}`);
            mkdirSync(group);
            const run = new ContainedRun(group, limits);
            if (existsSync(join(group, 'cgroup.kill')) && existsSync(join(group, 'cgroup.events'))) return run;
            run.remove();
            return null;
        } catch {
            return null;
        }
    }

    command(executable: string, args: readonly string[]): {readonly command: string; readonly args: readonly string[]} {
        return {command: '/bin/sh', args: ['-c', JOIN, join(this.group, 'cgroup.procs'), executable, ...args]};
    }

    /**
     * Waits for `running` or the cancellation, and then until nothing the run started is alive, also
     * after a success. It resolves only when the kernel reported the group empty, and otherwise rejects
     * with a `ProcessContainmentError`. How `running` itself ended is the caller's to read.
     */
    async settle(running: Promise<unknown>, cancellation: AbortSignal | undefined): Promise<void> {
        const ended = running.then(() => true, () => true);
        let abort = (): void => undefined;
        const aborted = new Promise<false>((resolve) => { abort = () => { resolve(false); }; });
        cancellation?.addEventListener('abort', abort, {once: true});
        if (cancellation?.aborted === true) abort();
        try {
            if (!await Promise.race([ended, aborted])) {
                await this.terminate();
                await this.kill();
                if (!await Promise.race([ended, delay(this.limits.settleMs, false)])) throw new ProcessContainmentError([]);
            }
            // Also after a cancellation: a child that was only being started has joined the group since.
            await this.kill();
        } finally {
            cancellation?.removeEventListener('abort', abort);
            this.remove();
        }
    }

    /** Asks first, so that Git can remove its lock files. */
    private async terminate(): Promise<void> {
        for (const pid of this.members()) {
            try { process.kill(pid, 'SIGTERM'); } catch { /* It ended in between. */ }
        }
        await this.emptied(this.limits.termGraceMs);
    }

    private async kill(): Promise<void> {
        if (this.isEmpty()) return;
        // A refused write ends nothing. Only the empty group below counts, whatever this did.
        try { writeFileSync(join(this.group, 'cgroup.kill'), '1'); } catch { /* The members are named below. */ }
        if (!await this.emptied(this.limits.killGraceMs)) throw new ProcessContainmentError(this.members());
    }

    private async emptied(withinMs: number): Promise<boolean> {
        for (const deadline = Date.now() + withinMs; !this.isEmpty(); await delay(POLL_MS)) if (Date.now() >= deadline) return false;
        return true;
    }

    /** Includes every group below this one. An unreadable answer is no proof. */
    private isEmpty(): boolean {
        try {
            return /^populated 0$/mu.test(readFileSync(join(this.group, 'cgroup.events'), 'utf8'));
        } catch {
            return false;
        }
    }

    /** The kernel lists a member of another pid namespace as 0, which `process.kill` would take for this process's own group. */
    private members(): readonly number[] {
        try {
            return readFileSync(join(this.group, 'cgroup.procs'), 'utf8').split('\n').map(Number).filter((pid) => pid > 0);
        } catch {
            return [];
        }
    }

    /** The kernel refuses to remove a group that still has a member. */
    private remove(): void {
        try {
            for (const entry of readdirSync(this.group, {withFileTypes: true})) if (entry.isDirectory()) rmdirSync(join(this.group, entry.name));
            rmdirSync(this.group);
        } catch { /* An empty group that stays behind does nothing. */ }
    }
}

/** Whether a contained run could start now. */
export function canContainRuns(): boolean {
    const run = ContainedRun.open();
    if (run === null) return false;
    void run.settle(Promise.resolve(), undefined);
    return true;
}
