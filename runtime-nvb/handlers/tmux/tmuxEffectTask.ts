import {Buffer} from 'node:buffer';
import {userInfo} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

import {grantExecutingTaskLeafCapability} from '../../../src/foundation/runtime/leaf/taskLeafCapability.js';
import {nodeRuntimeFileSystem} from '../../../src/foundation/task/runtime/runtimeFileSystem.js';
import {LaneTaskCatalog} from '../../../src/foundation/task/runtime/LaneTaskCatalog.js';
import {LaneInstallTaskRuntimePinSource} from '../../../src/foundation/task/runtime/laneTaskRuntimePinSource.js';
import {readTaskRuntimePin} from '../../../src/foundation/task/runtime/taskRuntimePin.js';
import {validateTmuxCommand, validateTmuxEnvironment, type TmuxEffectCommand} from '../../../src/foundation/runtime/leaf/TmuxAdapter.js';
import type {LeafInvocationResult} from '../../../src/contracts/leafRuntime.js';
import type {LaneRuntimeContext} from '../../../src/contracts/taskRuntime.js';
import {isAgentSessionLaunchRequest} from './workerLaunchCommand.js';
import {launchWorker, type WorkerLaunchResult} from './workerLaunchTask.js';

export const TASK_REQUEST_FLAG = '--wt-task-request';
const LAUNCH_CHECK_INTERVAL_MS = 1_000;

export interface TmuxTaskArgMap {
    get(key: string): unknown;
    getOriginalIndexes(key: string): readonly number[];
}

export interface TmuxTaskRequest extends TmuxEffectCommand {
    readonly schemaVersion: 1;
    readonly operation: 'tmux-effect';
    readonly environment: Readonly<Record<string, string>>;
}

export interface TmuxTaskResult {
    readonly schemaVersion: 1;
    readonly ok: boolean;
    readonly exitCode: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly wallTimeMs: number;
}

export function readTmuxTaskRequest(argMap: TmuxTaskArgMap): unknown {
    if (argMap.getOriginalIndexes(TASK_REQUEST_FLAG).length !== 1) return undefined;
    const value = argMap.get(TASK_REQUEST_FLAG);
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(value)) return undefined;
    try { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); } catch { return undefined; }
}

/** A thrown launch error becomes a failed task, which the executor journals as uncertain. */
export async function runTmuxTask(input: unknown): Promise<TmuxTaskResult | WorkerLaunchResult> {
    if (isAgentSessionLaunchRequest(input)) {
        try {
            return await launchWorker(input, {
                tmux: tmuxLeaf(), lane: runtimeContext(), currentUser: userInfo().username, pause: () => delay(LAUNCH_CHECK_INTERVAL_MS)
            });
        } catch (error) {
            return failure(null, error instanceof Error ? error.message : 'TMUX_TASK_FAILED');
        }
    }
    if (!isRequest(input)) return failure(null, 'TMUX_TASK_INPUT_INVALID');
    const command: TmuxEffectCommand = input;
    const reason = validateTmuxCommand(command);
    if (reason !== null) return failure(null, reason);
    try {
        const tmux = tmuxLeaf();
        const started = Date.now();
        const result = await tmux([command.command, ...command.argv]);
        const wallTimeMs = Date.now() - started;
        return result.outcome === 'completed'
            ? {schemaVersion: 1, ok: true, exitCode: 0, stdout: result.stdout, stderr: result.stderr, wallTimeMs}
            : {schemaVersion: 1, ok: false, exitCode: result.outcome === 'failed' ? result.exitCode : null,
                stdout: result.stdout, stderr: result.outcome === 'failed' ? result.stderr : result.stderr, wallTimeMs};
    } catch (error) {
        return failure(null, error instanceof Error ? error.message : 'TMUX_TASK_FAILED');
    }
}

/** Binds the `tmux.command` leaf of the lane's pinned runtime to this executing task. */
function tmuxLeaf(): (args: readonly string[]) => Promise<LeafInvocationResult> {
    const context = runtimeContext();
    const runtimeRoot = required('WT_RUNTIME_ROOT');
    const pin = readTaskRuntimePin(new LaneInstallTaskRuntimePinSource().readTaskRuntime(context.laneDir), runtimeRoot, nodeRuntimeFileSystem);
    const catalog = LaneTaskCatalog.open(pin, runtimeRoot, nodeRuntimeFileSystem);
    const leaf = grantExecutingTaskLeafCapability({catalog, files: nodeRuntimeFileSystem});
    return (args) => leaf.invoke({leafId: 'tmux.command', args, context});
}

function isRequest(value: unknown): value is TmuxTaskRequest {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return record.schemaVersion === 1 && record.operation === 'tmux-effect' && typeof record.command === 'string'
        && Array.isArray(record.argv) && record.argv.every((arg) => typeof arg === 'string')
        && typeof record.environment === 'object' && record.environment !== null
        && validateTmuxCommand(record as unknown as TmuxEffectCommand) === null
        && validateTmuxEnvironment(record.environment as TmuxTaskRequest['environment']) === null;
}

function runtimeContext(): LaneRuntimeContext {
    return {
        workspace: required('WT_WORKSPACE'), laneId: required('WT_LANE_ID'), initiativeId: required('WT_INITIATIVE_ID'),
        laneSlug: required('WT_LANE_SLUG'), laneDir: required('WT_LANE_DIR'), homeRepositoryId: required('WT_HOME_REPOSITORY_ID'),
        repositoriesFile: required('WT_REPOSITORIES_FILE'), runtimeRoot: required('WT_RUNTIME_ROOT'), runtimeVersion: required('WT_RUNTIME_VERSION'),
        knowledgeRoot: required('WT_KNOWLEDGE_ROOT'), baseEnvironment: {path: required('PATH'), home: required('HOME')}
    };
}

function required(name: string): string {
    const value = process.env[name];
    if (typeof value !== 'string' || value.length === 0) throw new Error(`missing ${name}`);
    return value;
}

function failure(exitCode: number | null, stderr: string): TmuxTaskResult {
    return {schemaVersion: 1, ok: false, exitCode, stdout: '', stderr, wallTimeMs: 0};
}
