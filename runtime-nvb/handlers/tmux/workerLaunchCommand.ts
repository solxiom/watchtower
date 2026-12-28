/**
 * The one command line a `dispatch-worker` request may become.
 *
 * tmux runs a multi-argument command directly, without a shell. The only shell
 * here is the login shell that puts the account's own CLI on `PATH`; its script
 * is a constant and every request value reaches it as a positional argument.
 *
 * No permission-bypass flag is added: a worker starts under whatever approval
 * policy its account configures.
 */
import {isWorkerLaunchProfile, isWorkerTargetName, type WorkerLaunchProfile} from '../../../src/contracts/workerRoutes.js';

export interface WorkerLaunchRequest extends WorkerLaunchProfile {
    readonly schemaVersion: 1;
    readonly operation: 'dispatch-worker';
    readonly batchId: string;
    readonly session: string;
    /** Absolute checkout the worker starts in. */
    readonly checkout: string;
    /** Absolute path of the accepted work brief. */
    readonly workBrief: string;
}

const REQUEST_FIELDS = 10;
/** Excludes `#` (tmux expands formats in `-c`) and `;` (tmux splits commands on a trailing one). */
const SAFE_PATH = /^\/[A-Za-z0-9 _./@+,=-]{0,1023}$/u;
const LOGIN_SCRIPT = 'cd -- "$1" && shift && exec "$@"';

export function isWorkerLaunchRequest(value: unknown): value is WorkerLaunchRequest {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.keys(record).length === REQUEST_FIELDS && record.schemaVersion === 1
        && record.operation === 'dispatch-worker' && isWorkerTargetName(record.batchId)
        && isWorkerTargetName(record.session) && isSafePath(record.checkout) && isSafePath(record.workBrief)
        && isWorkerLaunchProfile(record);
}

/** Arguments for the `tmux.command` leaf that start the worker detached. */
export function workerSessionArguments(request: WorkerLaunchRequest, currentUser: string, lane?: {laneDir: string; laneId: string}): readonly string[] {
    const account = request.osUser === currentUser ? [] : ['sudo', '-n', '-H', '-u', request.osUser, '--'];
    return [
        'new-session', '-d', '-s', request.session, '-c', request.checkout,
        ...account, 'bash', '-lic', LOGIN_SCRIPT, 'wt-worker', request.checkout, ...agentCommand(request, currentUser, lane)
    ];
}

function agentCommand(request: WorkerLaunchRequest, currentUser: string, lane?: {laneDir: string; laneId: string}): readonly string[] {
    const prompt = `Implement Watchtower work batch ${request.batchId}. `
        + `Read the work brief at ${request.workBrief} first and follow it exactly.`
        + (lane === undefined ? '' : workerEventFooter(request, currentUser, lane));
    return request.cliAdapterId === 'codex-cli'
        ? ['codex', '-m', request.model, '-c', `model_reasoning_effort="${request.effort}"`, prompt]
        : ['claude', '--model', request.model, '--effort', request.effort, prompt];
}

function isSafePath(value: unknown): value is string {
    return typeof value === 'string' && SAFE_PATH.test(value) && !value.split('/').includes('..');
}

function workerEventFooter(request: WorkerLaunchRequest, currentUser: string, lane: {laneDir: string; laneId: string}): string {
    if (!isSafePath(lane.laneDir) || !/^[a-f0-9-]{36}$/iu.test(lane.laneId)) throw new Error('WORKER_LANE_INVALID');
    const command = `wt worker event append --workspace='${lane.laneDir}' --lane=${lane.laneId} `
        + `--role=implementer --batch=${request.batchId} --session=${request.session}`;
    const account = request.osUser === currentUser ? '' : ` Run the following as the lane-owning account ${currentUser}.`;
    return `${account} When finished, record exactly one outcome using ${command} --type=handoff --json. `
        + `If blocked, use the same command with --type=blocked instead.`;
}
