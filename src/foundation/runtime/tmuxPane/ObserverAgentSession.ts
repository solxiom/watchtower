/**
 * Starts the lane's observer agent in its own tmux session and types one line
 * into it. Nothing else about tmux is reachable: no other session name pattern,
 * no kill, and no command text.
 *
 * It is CLI-side for the reason `TmuxPaneReader` is: a cataloged task would need
 * a new immutable runtime version before any lane could use it. The session
 * belongs to the current account's tmux server. Another account's agent runs
 * inside it through `sudo`, as a worker's does. The login shell puts that
 * account's CLI on `PATH`; its script is a constant and values are positional.
 */
import {userInfo} from 'node:os';
import {MAX_OBSERVER_LINE, type WatchObserverModelProfile} from '../../../contracts/watchObserver.js';
import {isObserverModel, observerConversationCommand} from '../endpoint/observerCliCommands.js';
import {NirvanaProcessInvoker} from '../leaf/NirvanaProcessInvoker.js';
import type {RuntimeProcessInvoker} from '../leaf/runtimeProcessPorts.js';

export interface ObserverAgentLaunch extends WatchObserverModelProfile {
    readonly session: string;
    readonly osUser: string;
    readonly instruction: string;
    /** The lane state the conversation opens with. */
    readonly state: string;
}

export interface ObserverAgentSessionOptions {
    /** Where the agent runs; it can change nothing there. */
    readonly cwd: string;
    readonly path: string;
    readonly home: string;
    readonly timeoutMs?: number;
    readonly currentUser?: string;
    readonly processes?: RuntimeProcessInvoker;
    /** Lets a terminal interface take in the typed line before Enter submits it. */
    readonly settle?: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const ENTER_DELAY_MS = 500;
/** The `-observe-` part keeps this adapter away from every worker session. */
const SESSION = /^[a-z0-9][a-z0-9-]{0,15}-observe-[A-Za-z0-9][A-Za-z0-9_-]{0,110}$/u;
const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
/** `#` and a trailing `;` are tmux syntax. */
const SAFE_PATH = /^\/[A-Za-z0-9 _./@+,=-]{0,1023}$/u;
const LOGIN_SCRIPT = 'cd -- "$1" && shift && exec "$@"';

export class ObserverAgentSession {
    private readonly processes: RuntimeProcessInvoker;
    private readonly currentUser: string;
    private readonly settle: () => Promise<void>;

    constructor(private readonly options: ObserverAgentSessionOptions) {
        this.processes = options.processes ?? new NirvanaProcessInvoker();
        this.currentUser = options.currentUser ?? userInfo().username;
        this.settle = options.settle ?? (() => new Promise((resolve) => { setTimeout(resolve, ENTER_DELAY_MS); }));
    }

    /** `false` when tmux refused, which includes a session of that name that already exists. */
    async start(launch: ObserverAgentLaunch): Promise<boolean> {
        const {session, osUser, instruction, state} = launch;
        assertSession(session);
        if (!OS_USER.test(osUser) || osUser === 'root' || !isObserverModel(launch.model)) {
            throw new TypeError('The observer agent needs one account and one model.');
        }
        const {cwd} = this.options;
        if (!SAFE_PATH.test(cwd)) throw new TypeError('The observer agent needs a plain absolute working directory.');
        const account = osUser === this.currentUser ? [] : ['sudo', '-n', '-H', '-u', osUser, '--'];
        return await this.tmux('new-session', '-d', '-s', session, '-c', cwd,
            ...account, 'bash', '-lic', LOGIN_SCRIPT, 'wt-observer', cwd, ...observerConversationCommand(launch, instruction, state));
    }

    /** Types one literal line and submits it. */
    async send(session: string, line: string): Promise<boolean> {
        assertSession(session);
        if (line.length === 0 || line.length > MAX_OBSERVER_LINE || /\p{Cc}/u.test(line)) throw new TypeError('The observer takes one bounded line.');
        const target = `=${session}:`;
        // tmux reads a trailing `;` of an argument as its command separator.
        if (!await this.tmux('send-keys', '-t', target, '-l', '--', line.replace(/;$/u, '\\;'))) return false;
        await this.settle();
        return await this.tmux('send-keys', '-t', target, 'Enter');
    }

    private async tmux(...args: readonly string[]): Promise<boolean> {
        const {cwd, path, home, timeoutMs = DEFAULT_TIMEOUT_MS} = this.options;
        const outcome = await this.processes.invoke({
            executable: '/usr/bin/env', args: ['tmux', ...args], cwd, environment: {PATH: path, HOME: home},
            cancellation: AbortSignal.timeout(timeoutMs), killSignal: 'SIGTERM'
        });
        return outcome.disposition === 'exited' && outcome.exitCode === 0;
    }
}

function assertSession(session: string): void {
    if (!SESSION.test(session)) throw new TypeError('The observer agent runs only in an observer session.');
}
