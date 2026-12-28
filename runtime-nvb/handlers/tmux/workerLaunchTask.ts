/**
 * Launches one worker session and reports what tmux can prove about it.
 *
 * The three outcomes stay distinct because the effect journal treats them
 * differently: a session that is alive after the settle window is applied, one
 * that provably does not exist is not applied, and anything else throws, so the
 * caller records an uncertain effect instead of a retryable failure.
 */
import type {LeafInvocationResult} from '../../../src/contracts/leafRuntime.js';
import {workerSessionArguments, type AgentSessionLaunchRequest} from './workerLaunchCommand.js';

export interface WorkerLaunchResult {
    readonly schemaVersion: 1;
    readonly operation: AgentSessionLaunchRequest['operation'];
    readonly applied: boolean;
    readonly changed: readonly string[];
    readonly unchanged: readonly string[];
    readonly warnings: readonly string[];
    readonly session: string;
}

export interface WorkerLaunchPorts {
    readonly tmux: (args: readonly string[]) => Promise<LeafInvocationResult>;
    readonly currentUser: string;
    readonly lane?: {laneDir: string; laneId: string};
    readonly pause: () => Promise<void>;
}

/** A missing CLI, a denied `sudo`, or an unreadable checkout ends the session within this many pauses. */
const SETTLE_CHECKS = 5;
const MAX_WARNING = 300;
const SESSION_ABSENT = /can't find session|no server running|error connecting to .*\(No such file or directory\)/u;

export async function launchWorker(request: AgentSessionLaunchRequest, ports: WorkerLaunchPorts): Promise<WorkerLaunchResult> {
    const started = await ports.tmux(workerSessionArguments(request, ports.currentUser, ports.lane));
    if (started.outcome === 'cancelled') throw new Error('WORKER_LAUNCH_CANCELLED');
    if (started.outcome === 'failed') {
        if (started.exitCode === null) throw new Error('WORKER_LAUNCH_UNKNOWN');
        return notApplied(request, `WORKER_SESSION_NOT_CREATED: ${started.stderr}`);
    }
    for (let check = 0; check < SETTLE_CHECKS; check += 1) {
        await ports.pause();
        if (!await sessionExists(request.session, ports)) {
            return notApplied(request, 'WORKER_EXITED_DURING_LAUNCH: the worker command ended before the settle window closed');
        }
    }
    return result(request, true, []);
}

async function sessionExists(session: string, ports: WorkerLaunchPorts): Promise<boolean> {
    const observed = await ports.tmux(['has-session', '-t', `=${session}`]);
    if (observed.outcome === 'completed') return true;
    if (observed.outcome === 'failed' && observed.exitCode === 1 && SESSION_ABSENT.test(observed.stderr)) return false;
    throw new Error('WORKER_LIVENESS_UNKNOWN');
}

function notApplied(request: AgentSessionLaunchRequest, warning: string): WorkerLaunchResult {
    return result(request, false, [warning.replace(/\s+/gu, ' ').trim().slice(0, MAX_WARNING)]);
}

function result(request: AgentSessionLaunchRequest, applied: boolean, warnings: readonly string[]): WorkerLaunchResult {
    return {
        schemaVersion: 1, operation: request.operation, applied, changed: applied ? [request.batchId] : [],
        unchanged: [], warnings, session: request.session
    };
}
