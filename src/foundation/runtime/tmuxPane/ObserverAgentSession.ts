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
import {createHash} from 'node:crypto';
import {userInfo} from 'node:os';
import {MAX_OBSERVER_LINE, type WatchObserverAdapter, type WatchObserverModelProfile} from '../../../contracts/watchObserver.js';
import {isObserverModel, observerConversationCommand} from '../endpoint/observerCliCommands.js';
import {NirvanaProcessInvoker} from '../leaf/NirvanaProcessInvoker.js';
import type {RuntimeProcessInvoker, RuntimeProcessOutcome} from '../leaf/runtimeProcessPorts.js';
import {inputHolds, inputRoom, isBusy, isInputEmpty, showsSubmitted, type PaneScreen} from './agentInputLine.js';

/** Which agent a session must hold before anything is typed into it. */
export interface ObserverAgentAddress {
    readonly session: string;
    readonly osUser: string;
    /** What the session must have been started with; the settings may have changed since. */
    readonly model: WatchObserverModelProfile;
}

/**
 * `withdrawn` when the permission ended first; `refused` when the input was not free or did not show the
 * line. Both may leave a draft, which only a person clears. `unconfirmed` follows an Enter after which
 * the conversation did not show the line.
 */
export type ObserverSendOutcome = 'submitted' | 'refused' | 'withdrawn' | 'unconfirmed';

interface AgentPane {
    readonly pane: string;
    /** Whether this adapter started it for this account with this model. */
    readonly ours: boolean;
    /** Whether it is the session's only pane, alive, not in copy mode, and runs the CLI. */
    readonly live: boolean;
    /** Whether somebody looks at it, whose terminal then sets its size. */
    readonly attached: boolean;
    readonly screen: PaneScreen;
}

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
    /** The pause before each look at what the CLI made of the typing. */
    readonly settle?: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const SETTLE_MS = 500;
/** The `-observe-` part keeps this adapter away from every worker session. */
const SESSION = /^[a-z0-9][a-z0-9-]{0,15}-observe-[A-Za-z0-9][A-Za-z0-9_-]{0,110}$/u;
const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
/** `#` and a trailing `;` are tmux syntax. */
const SAFE_PATH = /^\/[A-Za-z0-9 _./@+,=-]{0,1023}$/u;
const PANE = /^%\d+$/u;
/** What tmux names the foreground process of each CLI. */
const AGENT_COMMANDS: Readonly<Record<WatchObserverAdapter, readonly string[]>> = {
    claude: ['claude'], 'codex-cli': ['codex'], 'opencode-cli': ['opencode']
};
/** Both CLIs show typed text as it is up to about 800 characters at a time, and a sign for a paste above that. */
const MAX_CHUNK = 200;
/** A line must be seen in one row, so the window is wider than any terminal, and a card shorter than what a session may start with. */
const MAX_TYPED = 1_200;
const COLUMNS = '1220';
const ROWS = '50';
/** Together with the settling time, ten seconds for each chunk. */
const MAX_LOOKS = 20;
const LOGIN_SCRIPT = 'cd -- "$1" && shift && exec "$@"';

export class ObserverAgentSession {
    private readonly processes: RuntimeProcessInvoker;
    private readonly currentUser: string;
    private readonly settle: () => Promise<void>;

    constructor(private readonly options: ObserverAgentSessionOptions) {
        this.processes = options.processes ?? new NirvanaProcessInvoker();
        this.currentUser = options.currentUser ?? userInfo().username;
        this.settle = options.settle ?? (() => new Promise((resolve) => { setTimeout(resolve, SETTLE_MS); }));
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
        return await this.tmux('new-session', '-d', '-x', COLUMNS, '-y', ROWS, '-s', session, '-c', cwd,
            ...account, 'bash', '-lic', LOGIN_SCRIPT, markOf(launch), cwd, ...observerConversationCommand(launch, instruction, state));
    }

    /**
     * How long a line this agent's input can take and show in one row; 0 while it is not free, `null` when
     * the session is another launch. A window that a terminal left narrow gets its width back for the next time.
     */
    async room(target: ObserverAgentAddress): Promise<number | null> {
        assertSession(target.session);
        const look = await this.look(target);
        if (look === null) return 0;
        if (!look.ours) return null;
        if (look.live && !look.attached && look.screen.width < Number(COLUMNS)) {
            // `resize-window` pins the size. Without the pin, the next terminal that attaches gets its own again.
            await this.tmux('resize-window', '-t', look.pane, '-x', COLUMNS, '-y', ROWS, ';', 'set-option', '-w', '-u', '-t', look.pane, 'window-size');
            return 0;
        }
        return isFree(target, look) ? roomOf(look) : 0;
    }

    /**
     * Types one literal line and submits it, only into the pane this adapter started for this agent,
     * and only into an empty input line. The line goes in piece by piece, and each piece must be seen before
     * the next. Enter follows while the input shows this whole line in one row and nothing else, so it can never answer
     * a dialog or submit a person's draft. It counts as submitted only when the conversation then shows it,
     * so a line should be unlike every earlier one. `permitted` is asked right before every key, Enter included.
     */
    async send(target: ObserverAgentAddress, line: string, permitted: () => boolean = () => true): Promise<ObserverSendOutcome> {
        const {adapter} = target.model;
        assertSession(target.session);
        if (line.length === 0 || line.length > MAX_OBSERVER_LINE || /\p{Cc}/u.test(line)) throw new TypeError('The observer takes one bounded line.');
        const before = await this.look(target);
        if (before === null || !isFree(target, before) || line.length > roomOf(before)) return 'refused';
        const {pane} = before;
        for (let typed = ''; typed !== line;) {
            if (!permitted()) return 'withdrawn';
            const chunk = [...line.slice(typed.length)].slice(0, MAX_CHUNK).join('');
            typed += chunk;
            const shown = typed;
            // tmux reads a trailing `;` of an argument as its command separator.
            if (!await this.tmux('send-keys', '-t', pane, '-l', '--', chunk.replace(/;$/u, '\\;'))
                || !await this.eventually(target, (look) => look.pane === pane && inputHolds(adapter, look.screen, shown))) return 'refused';
        }
        if (!permitted()) return 'withdrawn';
        // Also after an error or a timeout the key may have arrived, so only the conversation decides.
        await this.tmux('send-keys', '-t', pane, 'Enter');
        return await this.eventually(target, (look) => look.pane === pane && showsSubmitted(adapter, look.screen, line)) ? 'submitted' : 'unconfirmed';
    }

    /** A CLI takes a long line in over many screens, so this waits for what must be seen instead of for a time. */
    private async eventually(target: ObserverAgentAddress, seen: (look: AgentPane) => boolean): Promise<boolean> {
        for (let turn = 0; turn < MAX_LOOKS; turn += 1) {
            await this.settle();
            const look = await this.look(target);
            if (look === null || !look.ours || !look.live) return false;
            if (seen(look)) return true;
        }
        return false;
    }

    /**
     * One look at the pane and its screen. tmux itself matches the start command, whose text an operator's
     * own command does not have, and which names the account, the launch profile, and the CLI.
     */
    private async look({session, osUser, model}: ObserverAgentAddress): Promise<AgentPane | null> {
        const own = osUser === this.currentUser;
        const [cli] = observerConversationCommand(model, '', '');
        const started = `${own ? '' : `sudo -n -H -u ${osUser} -- `}bash -lic * ${markOf(model)} * ${cli} *`;
        const target = `=${session}:`;
        const {disposition, exitCode, stdout} = await this.invoke('display-message', '-p', '-t', target,
            `#{pane_id}|#{session_windows}|#{window_panes}|#{pane_dead}|#{pane_in_mode}|#{m:${started},#{pane_start_command}}|#{pane_current_command}|#{cursor_x}|#{cursor_y}|#{pane_width}|#{session_attached}`,
            ';', 'capture-pane', '-p', '-e', '-t', target);
        if (disposition !== 'exited' || exitCode !== 0) return null;
        const [head, ...rows] = stdout.split('\n');
        const [pane, windows, panes, dead, mode, ours, command, x, y, width, attached] = head.split('|');
        if (!PANE.test(pane)) return null;
        // Another account's agent runs inside `sudo`. A shell is never one: the start command replaces its shell.
        const running = own ? AGENT_COMMANDS[model.adapter].includes(command) : command === 'sudo';
        return {
            pane, ours: ours === '1', live: [windows, panes, dead, mode].join() === '1,1,0,0' && running, attached: attached !== '0',
            screen: {rows, width: Number(width), cursorX: Number(x), cursorY: Number(y)}
        };
    }

    private async tmux(...args: readonly string[]): Promise<boolean> {
        const {disposition, exitCode} = await this.invoke(...args);
        return disposition === 'exited' && exitCode === 0;
    }

    private async invoke(...args: readonly string[]): Promise<RuntimeProcessOutcome> {
        const {cwd, path, home, timeoutMs = DEFAULT_TIMEOUT_MS} = this.options;
        return await this.processes.invoke({
            executable: '/usr/bin/env', args: ['tmux', ...args], cwd, environment: {PATH: path, HOME: home},
            cancellation: AbortSignal.timeout(timeoutMs), killSignal: 'SIGTERM'
        });
    }
}

function assertSession(session: string): void {
    if (!SESSION.test(session)) throw new TypeError('The observer agent runs only in an observer session.');
}

function isFree({model: {adapter}}: ObserverAgentAddress, {ours, live, screen}: AgentPane): boolean {
    return ours && live && isInputEmpty(adapter, screen) && !isBusy(adapter, screen);
}

function roomOf({screen}: AgentPane): number {
    return Math.min(MAX_TYPED, inputRoom(screen.width));
}

/** Part of the start command, so tmux keeps what a session was started with for as long as it lives. */
function markOf({adapter, model, effort}: WatchObserverModelProfile): string {
    return `wt-observer-${createHash('sha256').update(JSON.stringify([adapter, model, effort])).digest('hex').slice(0, 16)}`;
}
