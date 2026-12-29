/**
 * The single injected process port used by the lane task runtime. Both the
 * pinned NVB target adapter and the cataloged leaf invoker depend on this port,
 * so argv construction, shell-mode prevention, environment allowlisting, and
 * exit/signal preservation have exactly one owner.
 */

/** An argv-only request; no member can carry a shell string or a command line. */
export interface RuntimeProcessRequest {
    /** Absolute executable path. Never a name resolved through `PATH`. */
    readonly executable: string;
    readonly args: readonly string[];
    readonly cwd: string;
    /** The complete child environment. Nothing is inherited from this process. */
    readonly environment: Readonly<Record<string, string>>;
    /** Cancellation source; when aborted the child receives `killSignal`. */
    readonly cancellation?: AbortSignal;
    /** Signal delivered on cancellation. */
    readonly killSignal: NodeJS.Signals;
    /** Start the child in a new session. A terminal's Ctrl-C then reaches it only through `cancellation`. */
    readonly withoutTerminal?: boolean;
    /**
     * Return only when nothing the child started is alive, whether it succeeded, failed, or was
     * cancelled. Rejects with a `ProcessContainmentError` when that cannot be proved, and starts
     * nothing (`unavailable`) on a host that cannot contain it.
     */
    readonly contained?: boolean;
    readonly onStdoutLine?: (line: string) => void;
}

export type RuntimeProcessDisposition = 'exited' | 'cancelled' | 'unavailable' | 'failed';

/**
 * The observed process outcome. `exitCode` and `signal` preserve what the child
 * reported; `disposition` classifies how the process ended so a caller never has
 * to infer cancellation from an exit code.
 */
export interface RuntimeProcessOutcome {
    readonly disposition: RuntimeProcessDisposition;
    readonly exitCode: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly stdout: string;
    readonly stderr: string;
    /** For a contained run, once it is proved that no process of it is left. */
    readonly ended?: true;
}

export interface RuntimeProcessInvoker {
    invoke(request: RuntimeProcessRequest): Promise<RuntimeProcessOutcome>;
}
