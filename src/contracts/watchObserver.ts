/**
 * What `wt watch` and `wt status` both need to know about the lane observer
 * (`docs/spec/v1.md` §11.4, "Observer operator automation"): its CLI adapters,
 * its tmux session name, and the small state file the watcher refreshes.
 * Nothing here performs I/O.
 */
import type {JsonObject} from './types.js';
import type {WorkerEffort} from './workerRoutes.js';

export const WATCH_OBSERVER_ADAPTERS = ['claude', 'codex-cli', 'opencode-cli'] as const;
export type WatchObserverAdapter = typeof WATCH_OBSERVER_ADAPTERS[number];

export interface WatchObserverModelProfile {
    readonly adapter: WatchObserverAdapter;
    readonly model: string;
    readonly effort: WorkerEffort;
}

/** The longest line typed into the observer agent's session. */
export const MAX_OBSERVER_LINE = 4096;

/** Written by the watcher on every observed pass and read by `wt status`. It decides nothing. */
export const WATCH_OBSERVER_STATE_PATH = 'state/watch-observer.json';
/** Two watch intervals: an older state file describes a watcher that no longer runs. */
export const WATCH_OBSERVER_STATE_FRESH_MS = 2 * 150_000;

const RECORDED_PHASES = ['idle', 'watching', 'attention'] as const;
export type WatchObserverRecordedPhase = typeof RECORDED_PHASES[number];

export interface WatchObserverState {
    readonly schemaVersion: 1;
    readonly at: string;
    readonly phase: WatchObserverRecordedPhase;
}

/** The observer's agent session as `wt status` shows it. */
export interface StatusObserverView extends JsonObject {
    readonly role: 'observer';
    readonly session: string;
    readonly osUser: string;
    /** `null` when tmux could not be observed. */
    readonly present: boolean | null;
    /** `unknown` when no watcher refreshed the observer's state recently. */
    readonly phase: WatchObserverRecordedPhase | 'unknown';
    readonly launch: 'managed';
}

/** One session per lane and account, on the watching account's tmux server. */
export function watchObserverSessionName(tmuxPrefix: string, laneSlug: string, osUser: string): string {
    return `${tmuxPrefix}-observe-${laneSlug}-${osUser}`;
}

/** `null` for anything but the closed document. */
export function parseWatchObserverState(text: string): WatchObserverState | null {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return null; }
    if (typeof value !== 'object' || value === null) return null;
    const {schemaVersion, at, phase} = value as Record<string, unknown>;
    const known = RECORDED_PHASES.find((candidate) => candidate === phase);
    if (schemaVersion !== 1 || typeof at !== 'string' || Number.isNaN(Date.parse(at)) || known === undefined) return null;
    return {schemaVersion, at, phase: known};
}
