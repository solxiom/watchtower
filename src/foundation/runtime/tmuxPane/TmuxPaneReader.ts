/**
 * Reads the visible text of one exactly named tmux session, and nothing else.
 *
 * It is CLI-side only. `runtime/leaf/` and `observation/` ship in the packaged
 * lane runtime, whose published versions are immutable, so a module added there
 * would need a new runtime version. A caller supplies a session name; no tmux
 * command, flag, or target syntax is reachable.
 */
import {NirvanaProcessInvoker} from '../leaf/NirvanaProcessInvoker.js';
import type {RuntimeProcessInvoker} from '../leaf/runtimeProcessPorts.js';

export interface TmuxPaneReaderOptions {
    readonly cwd: string;
    /** The `PATH` tmux is found on; the default socket of the current account is used. */
    readonly path: string;
    readonly timeoutMs?: number;
    readonly processes?: RuntimeProcessInvoker;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export class TmuxPaneReader {
    private readonly processes: RuntimeProcessInvoker;

    constructor(private readonly options: TmuxPaneReaderOptions) {
        this.processes = options.processes ?? new NirvanaProcessInvoker();
    }

    /** Wrapped lines are joined. The text is an observation, never a lifecycle fact. */
    async captureVisiblePane(session: string): Promise<string> {
        if (!SESSION.test(session)) throw new TypeError('A tmux pane is read only by one exact session name.');
        const {cwd, path, timeoutMs = DEFAULT_TIMEOUT_MS} = this.options;
        const outcome = await this.processes.invoke({
            // `=` matches the whole session name and `:` selects its active pane.
            executable: '/usr/bin/env', args: ['tmux', 'capture-pane', '-p', '-J', '-t', `=${session}:`],
            cwd, environment: {PATH: path}, cancellation: AbortSignal.timeout(timeoutMs), killSignal: 'SIGTERM'
        });
        if (outcome.disposition !== 'exited' || outcome.exitCode !== 0) throw new Error('tmux did not print the pane.');
        return outcome.stdout;
    }
}
