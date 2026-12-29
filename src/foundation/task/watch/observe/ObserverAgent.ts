/**
 * Keeps the lane's observer agent alive in tmux and tells it when the lane's
 * state changed.
 *
 * It starts a missing session, waiting longer after each attempt that did not
 * last, and otherwise reuses the one it finds, so an operator's conversation
 * survives a watcher restart. It never ends a session.
 */
import {createHash, randomUUID} from 'node:crypto';
import {MAX_OBSERVER_LINE, type WatchObserverModelProfile} from '../../../../contracts/watchObserver.js';
import type {ObserverAgentAddress, ObserverAgentLaunch, ObserverSendOutcome} from '../../../runtime/index.js';
import {fitCard, type LaneCard} from './laneCard.js';
import {OBSERVER_AGENT_INSTRUCTION} from './observerAgentPrompt.js';
import type {SignalLine} from './SignalOutbox.js';

export interface ObserverAgentOptions {
    readonly clock: {now(): Date};
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    /** The only two things that can be done to the session. */
    readonly terminal: {
        start(launch: ObserverAgentLaunch): Promise<boolean>;
        /** How many characters the agent's input can show in one row; 0 while it is not free, `null` when the session was started otherwise. */
        room(address: ObserverAgentAddress): Promise<number | null>;
        /** `submitted` only when the agent's conversation shows exactly this line. */
        send(address: ObserverAgentAddress, line: string, permitted: () => boolean): Promise<ObserverSendOutcome>;
    };
}

export interface ObserverAgentTarget {
    readonly session: string;
    readonly osUser: string;
    readonly model: WatchObserverModelProfile;
}

/**
 * `failed` is reported once per attempt; `waiting` is the pause between two attempts. `mismatched` is a
 * session that was not started with these settings; `unconfirmed` a card nobody can prove was taken.
 */
export type ObserverAgentState = 'started' | 'running' | 'waiting' | 'failed' | 'withdrawn' | 'mismatched' | 'unconfirmed';

export interface ObserverAgentBeat {
    readonly state: ObserverAgentState;
    /** The signals of the card the agent was given. */
    readonly delivered: readonly SignalLine[];
}

const FIRST_RETRY_MS = 150_000;
const LONGEST_RETRY_MS = 3_600_000;

export class ObserverAgent {
    private retryMs = FIRST_RETRY_MS;
    private nextStart = 0;
    /** An unproved card is given again, but each may cost a model turn, so ever later. */
    private cardRetryMs = FIRST_RETRY_MS;
    private nextCard = 0;
    /** What the running session was last told. */
    private told: string | null = null;

    constructor(private readonly options: ObserverAgentOptions) {}

    /** `permitted` says whether the lane's settings still want this agent; it is asked right before each step. */
    async keep(target: ObserverAgentTarget, card: LaneCard, permitted: () => boolean): Promise<ObserverAgentBeat> {
        const {sessions, terminal, clock} = this.options;
        const {session, osUser, model} = target;
        // A delivered signal leaves the next card. That alone is no news.
        const quiet = {...card, workerSignals: [], omittedSignals: 0};
        const digest = createHash('sha256').update(JSON.stringify(quiet), 'utf8').digest('hex');
        const now = clock.now().getTime();
        if ((await sessions.listSessionNames()).includes(session)) {
            this.retryMs = FIRST_RETRY_MS;
            return await this.tell(target, card, digest, permitted);
        }
        if (now < this.nextStart) return {state: 'waiting', delivered: []};
        if (!permitted()) return {state: 'withdrawn', delivered: []};
        this.nextStart = now + this.retryMs;
        this.retryMs = Math.min(this.retryMs * 2, LONGEST_RETRY_MS);
        this.told = null;
        // tmux accepts a session whose CLI then fails, so the opening state carries no signal: a typed card does.
        const state = fitCard(quiet, MAX_OBSERVER_LINE)?.line ?? '';
        if (!await terminal.start({...model, session, osUser, instruction: OBSERVER_AGENT_INSTRUCTION, state})) {
            return {state: 'failed', delivered: []};
        }
        this.told = digest;
        return {state: 'started', delivered: []};
    }

    private async tell({session, osUser, model}: ObserverAgentTarget, card: LaneCard, digest: string, permitted: () => boolean): Promise<ObserverAgentBeat> {
        const {terminal, clock} = this.options;
        const address = {session, osUser, model};
        // Asked on every pass: a quiet lane has nothing to tell, but its session can still be the wrong one.
        const room = await terminal.room(address);
        if (room === null) return {state: 'mismatched', delivered: []};
        if (clock.now().getTime() < this.nextCard || (this.told === digest && card.workerSignals.length === 0)) return {state: 'running', delivered: []};
        // The ID makes this card unlike every earlier one, so the conversation can prove it.
        const fitted = fitCard({cardId: randomUUID().slice(0, 8), ...card}, room);
        if (fitted === null) return {state: 'running', delivered: []};
        const outcome = await terminal.send(address, fitted.line, permitted);
        if (outcome === 'withdrawn') return {state: 'withdrawn', delivered: []};
        if (outcome === 'refused') return {state: 'running', delivered: []};
        if (outcome === 'unconfirmed') {
            this.nextCard = clock.now().getTime() + this.cardRetryMs;
            this.cardRetryMs = Math.min(this.cardRetryMs * 2, LONGEST_RETRY_MS);
            return {state: 'unconfirmed', delivered: []};
        }
        this.cardRetryMs = FIRST_RETRY_MS;
        // Signals may have taken the place of state, which the next card then brings.
        this.told = fitted.trimmed && fitted.signals.length > 0 ? null : digest;
        return {state: 'running', delivered: fitted.signals};
    }
}
