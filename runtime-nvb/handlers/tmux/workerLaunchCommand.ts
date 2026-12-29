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

interface SessionLaunchBase extends WorkerLaunchProfile {
    readonly schemaVersion: 1;
    readonly batchId: string;
    readonly session: string;
    readonly checkout: string;
}

export interface WorkerLaunchRequest extends SessionLaunchBase {
    readonly operation: 'dispatch-worker';
    readonly workBrief: string;
}

export interface ReviewerLaunchRequest extends SessionLaunchBase {
    readonly operation: 'dispatch-reviewer';
    readonly reviewBrief: string;
}

export type AgentSessionLaunchRequest = WorkerLaunchRequest | ReviewerLaunchRequest;

const WORKER_FIELDS = 10;
const REVIEWER_FIELDS = 10;
/** Excludes `#` (tmux expands formats in `-c`) and `;` (tmux splits commands on a trailing one). */
const SAFE_PATH = /^\/[A-Za-z0-9 _./@+,=-]{0,1023}$/u;
const LOGIN_SCRIPT = 'cd -- "$1" && shift && exec "$@"';

export function isWorkerLaunchRequest(value: unknown): value is WorkerLaunchRequest {
    return isSessionLaunch(value, 'dispatch-worker', 'workBrief', WORKER_FIELDS);
}

export function isReviewerLaunchRequest(value: unknown): value is ReviewerLaunchRequest {
    return isSessionLaunch(value, 'dispatch-reviewer', 'reviewBrief', REVIEWER_FIELDS);
}

export function isAgentSessionLaunchRequest(value: unknown): value is AgentSessionLaunchRequest {
    return isWorkerLaunchRequest(value) || isReviewerLaunchRequest(value);
}

/** Arguments for the `tmux.command` leaf that start the worker detached. */
export function workerSessionArguments(request: AgentSessionLaunchRequest, currentUser: string, lane?: {laneDir: string; laneId: string}): readonly string[] {
    const account = request.osUser === currentUser ? [] : ['sudo', '-n', '-H', '-u', request.osUser, '--'];
    return [
        'new-session', '-d', '-s', request.session, '-c', request.checkout,
        ...account, 'bash', '-lic', LOGIN_SCRIPT, 'wt-worker', request.checkout, ...agentCommand(request, currentUser, lane)
    ];
}

function agentCommand(request: AgentSessionLaunchRequest, currentUser: string, lane?: {laneDir: string; laneId: string}): readonly string[] {
    const prompt = request.operation === 'dispatch-worker'
        ? `Implement Watchtower work batch ${request.batchId}. Read the work brief at ${request.workBrief} first and follow it exactly.`
            + (lane === undefined ? '' : implementerEventFooter(request, currentUser, lane))
        : `Review Watchtower batch ${request.batchId} as an independent reviewer. Read the review brief at ${request.reviewBrief} first and follow it exactly.`
            + (lane === undefined ? '' : reviewerEventFooter(request, currentUser, lane));
    return request.cliAdapterId === 'codex-cli'
        ? ['codex', '-m', request.model, '-c', `model_reasoning_effort="${request.effort}"`, prompt]
        : ['claude', '--model', request.model, '--effort', request.effort, prompt];
}

function isSessionLaunch(value: unknown, operation: string, briefKey: string, fieldCount: number): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.keys(record).length === fieldCount && record.schemaVersion === 1 && record.operation === operation
        && isWorkerTargetName(record.batchId) && isWorkerTargetName(record.session) && isSafePath(record.checkout)
        && isSafePath(record[briefKey]) && isWorkerLaunchProfile(record);
}

function isSafePath(value: unknown): value is string {
    return typeof value === 'string' && SAFE_PATH.test(value) && !value.split('/').includes('..');
}

function implementerEventFooter(request: WorkerLaunchRequest, currentUser: string, lane: {laneDir: string; laneId: string}): string {
    return eventFooter(request, currentUser, lane, 'implementer',
        'When finished, record exactly one outcome using', '--type=handoff --json. If blocked, use the same command with --type=blocked instead.');
}

function reviewerEventFooter(request: ReviewerLaunchRequest, currentUser: string, lane: {laneDir: string; laneId: string}): string {
    return eventFooter(request, currentUser, lane, 'reviewer',
        'When review is complete, record exactly one outcome using', '--type=accept --commits=\'{"<repoId>":"<full-sha>"}\' --json, or --type=reject --json.');
}

function eventFooter(
    request: AgentSessionLaunchRequest, currentUser: string, lane: {laneDir: string; laneId: string},
    role: 'implementer' | 'reviewer', lead: string, tail: string
): string {
    if (!isSafePath(lane.laneDir) || !/^[a-f0-9-]{36}$/iu.test(lane.laneId)) throw new Error('WORKER_LANE_INVALID');
    const target = `--workspace='${lane.laneDir}' --lane=${lane.laneId} --role=${role} --batch=${request.batchId} --session=${request.session}`;
    const account = request.osUser === currentUser ? '' : ` Run wt commands as the lane-owning account ${currentUser}.`;
    return `${account} ${lead} wt worker event append ${target} ${tail}${signalFooter(target, role)}`;
}

/** An agent that stops without a word is found only by a later heartbeat, so it says so itself. */
function signalFooter(target: string, role: 'implementer' | 'reviewer'): string {
    return ' Whenever you stop for any reason (finished turn, blocked, open question, outcome ready but not recorded yet, interrupted), '
        + `also run this before you end the turn: wt worker signal emit ${target} --reason=idle --json. `
        + "Instead of idle, use --reason=blocked or --reason=question with --message='<one line>' when you need someone, and "
        + `--reason=${role === 'reviewer' ? 'review-done' : 'outcome-ready'} while your outcome is not recorded. `
        + 'A signal never replaces the recorded outcome.';
}
