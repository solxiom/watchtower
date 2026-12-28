/**
 * Closed contract for the operator-owned worker routes a preauthorized
 * `dispatch-batch` launches (`docs/spec/v1.md` §11.4,
 * `docs/spec/coordinator-automation.md` §14.1).
 *
 * A route selects from closed values; it never carries a command. The packaged
 * `wt:tmux:effect` task owns the command line built from these fields, so the
 * document cannot introduce an executable, a flag, or shell syntax.
 */

export const WORKER_CLI_ADAPTERS = ['claude-cli', 'codex-cli'] as const;
export type WorkerCliAdapter = typeof WORKER_CLI_ADAPTERS[number];

export const WORKER_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type WorkerEffort = typeof WORKER_EFFORTS[number];

/** The values that decide which account runs which paid agent. */
export interface WorkerLaunchProfile {
    readonly osUser: string;
    readonly cliAdapterId: WorkerCliAdapter;
    readonly model: string;
    readonly effort: WorkerEffort;
}

/** One batch's launch profile, bound to the coordinator endpoint that must admit it. */
export interface WorkerRoute extends WorkerLaunchProfile {
    readonly batchId: string;
    readonly endpointId: string;
}

export interface WorkerRoutesDocument {
    readonly schemaVersion: 1;
    readonly routes: readonly WorkerRoute[];
}

/** Batch and session names become a tmux target, where `.` and `:` are syntax. */
const TARGET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u;
const ENDPOINT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;

export function isWorkerTargetName(value: unknown): value is string {
    return typeof value === 'string' && TARGET_NAME.test(value);
}

/** `root` is never a worker account. */
export function isWorkerLaunchProfile(value: Readonly<Record<string, unknown>>): boolean {
    return typeof value.osUser === 'string' && OS_USER.test(value.osUser) && value.osUser !== 'root'
        && WORKER_CLI_ADAPTERS.some((adapter) => adapter === value.cliAdapterId)
        && typeof value.model === 'string' && MODEL.test(value.model)
        && WORKER_EFFORTS.some((effort) => effort === value.effort);
}

export function isWorkerRoute(value: unknown): value is WorkerRoute {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.keys(record).length === 6 && isWorkerTargetName(record.batchId)
        && typeof record.endpointId === 'string' && ENDPOINT_ID.test(record.endpointId)
        && isWorkerLaunchProfile(record);
}
