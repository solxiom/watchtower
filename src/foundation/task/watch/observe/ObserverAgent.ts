/**
 * Keeps the lane's observer agent alive in tmux and tells it when the lane's
 * state changed.
 *
 * It starts a missing session, waiting longer after each attempt that did not
 * last, and otherwise reuses the one it finds, so an operator's conversation
 * survives a watcher restart. It never ends a session.
 */
import {createHash} from 'node:crypto';
import type {WatchObserverModelProfile} from '../../../../contracts/watchObserver.js';
import {cardLine, type LaneCard} from './laneCard.js';
import {OBSERVER_AGENT_INSTRUCTION} from './observerAgentPrompt.js';

export interface ObserverAgentOptions {
    readonly clock: {now(): Date};
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    readonly panes: {captureVisiblePane(session: string): Promise<string>};
    /** The only two things that can be done to the session. */
    readonly terminal: {
        start(launch: WatchObserverModelProfile & {
            readonly session: string; readonly osUser: string; readonly instruction: string; readonly state: string;
        }): Promise<boolean>;
        send(session: string, line: string): Promise<boolean>;
    };
}

export interface ObserverAgentTarget {
    readonly session: string;
    readonly osUser: string;
    readonly model: WatchObserverModelProfile;
}

/** `failed` is reported once per attempt; `waiting` is the pause between two attempts. */
export type ObserverAgentState = 'started' | 'running' | 'waiting' | 'failed';

const FIRST_RETRY_MS = 150_000;
const LONGEST_RETRY_MS = 3_600_000;
const MAX_UNTOLD = 8;
/**
 * A typed card must never answer one of these. They are whole phrases of the CLIs' own dialogs, because the
 * agent's last reply stays on the screen and single words like "approve" would hold back every later card.
 */
const DIALOG = /(?:do you trust|yes, i trust|press enter to|do you want to|select (?:a )?login method|(?:log|sign) in with|\(y\/n\)|\[y\/n\])/iu;

export class ObserverAgent {
    private retryMs = FIRST_RETRY_MS;
    private nextStart = 0;
    /** What the running session was last told. */
    private told: string | null = null;
    /** Signals no card has delivered yet. */
    private untold: readonly object[] = [];

    constructor(private readonly options: ObserverAgentOptions) {}

    async keep(target: ObserverAgentTarget, card: LaneCard): Promise<ObserverAgentState> {
        const {sessions, terminal, clock} = this.options;
        const {session, osUser, model} = target;
        this.untold = [...this.untold, ...card.workerSignals].slice(-MAX_UNTOLD);
        // A delivered signal leaves the next card. That alone is no news.
        const digest = createHash('sha256').update(JSON.stringify({...card, workerSignals: []}), 'utf8').digest('hex');
        const line = cardLine({...card, workerSignals: this.untold});
        if ((await sessions.listSessionNames()).includes(session)) {
            this.retryMs = FIRST_RETRY_MS;
            if ((this.told !== digest || this.untold.length > 0) && await this.tell(session, line)) this.delivered(digest);
            return 'running';
        }
        const now = clock.now().getTime();
        if (now < this.nextStart) return 'waiting';
        this.nextStart = now + this.retryMs;
        this.retryMs = Math.min(this.retryMs * 2, LONGEST_RETRY_MS);
        this.told = null;
        if (!await terminal.start({...model, session, osUser, instruction: OBSERVER_AGENT_INSTRUCTION, state: line})) return 'failed';
        this.delivered(digest);
        return 'started';
    }

    private delivered(digest: string): void {
        this.told = digest;
        this.untold = [];
    }

    private async tell(session: string, line: string): Promise<boolean> {
        const {panes, terminal} = this.options;
        return !DIALOG.test(lastLines(await panes.captureVisiblePane(session))) && await terminal.send(session, line);
    }
}

/** A dialog is at the bottom of the screen; the conversation above it may use the same words. */
function lastLines(pane: string): string {
    return pane.split('\n').filter((line) => line.trim() !== '').slice(-12).join('\n');
}
