/**
 * One bounded text question to the `claude` CLI, with every tool removed.
 *
 * A caller supplies a model, an instruction, and an input; it cannot supply an
 * executable, a flag, or an environment. The model has no tools, no project
 * customizations, and no MCP servers, so its only output is the returned text.
 *
 * It runs as the current account and finds `claude` on the given `PATH`. The
 * shell exists only to give the child a finite stdin, which the process port
 * cannot express: its script is a constant, arguments are positional, and the
 * input travels in the child's environment, which other accounts cannot read.
 */
import {isAbsolute} from 'node:path';
import type {WorkerEffort} from '../../../contracts/workerRoutes.js';
import {NirvanaProcessInvoker} from '../leaf/NirvanaProcessInvoker.js';
import type {RuntimeProcessInvoker} from '../leaf/runtimeProcessPorts.js';

export interface ToollessClaudeRequest {
    readonly model: string;
    readonly effort: WorkerEffort;
    readonly instruction: string;
    readonly input: string;
    readonly cancellation: AbortSignal;
}

export interface ToollessClaudeOptions {
    readonly cwd: string;
    readonly path: string;
    readonly home: string;
    readonly timeoutMs?: number;
    readonly processes?: RuntimeProcessInvoker;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;
const STDIN_SCRIPT = 'exec "$@" <<<"$WT_ENDPOINT_INPUT"';

export class ToollessClaudeEndpoint {
    private readonly processes: RuntimeProcessInvoker;

    constructor(private readonly options: ToollessClaudeOptions) {
        if (!isAbsolute(options.cwd)) throw new TypeError('The model endpoint needs an absolute working directory.');
        this.processes = options.processes ?? new NirvanaProcessInvoker();
    }

    /** The answer, or `null` when the CLI is missing, failed, timed out, was cancelled, or said too much. */
    async ask(request: ToollessClaudeRequest): Promise<string | null> {
        const {model, effort, instruction, input, cancellation} = request;
        if (!MODEL.test(model) || Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES || input.includes('\0')) return null;
        const {cwd, path, home, timeoutMs = DEFAULT_TIMEOUT_MS} = this.options;
        const outcome = await this.processes.invoke({
            executable: '/bin/bash',
            args: ['-c', STDIN_SCRIPT, 'wt-endpoint', 'claude', '-p', '--model', model, '--effort', effort,
                '--tools', '', '--safe-mode', '--strict-mcp-config', '--no-session-persistence',
                '--output-format', 'text', '--system-prompt', instruction],
            cwd, environment: {PATH: path, HOME: home, WT_ENDPOINT_INPUT: input},
            cancellation: AbortSignal.any([cancellation, AbortSignal.timeout(timeoutMs)]), killSignal: 'SIGTERM'
        });
        if (outcome.disposition !== 'exited' || outcome.exitCode !== 0) return null;
        return Buffer.byteLength(outcome.stdout, 'utf8') > MAX_OUTPUT_BYTES ? null : outcome.stdout;
    }
}
