import {userInfo} from 'node:os';
import type {StatusObserverView} from '../../contracts/index.js';
import {
    DISPATCH_EDGES_PATH, MAX_DISPATCH_EDGES_BYTES, foldDispatchEdges, type DispatchEdge
} from '../../contracts/watchDispatchEdges.js';
import {
    WATCH_OBSERVER_STATE_FRESH_MS, WATCH_OBSERVER_STATE_PATH, parseWatchObserverState, watchObserverSessionName
} from '../../contracts/watchObserver.js';
import {parseWatchObserverConfig, type WatchObserverConfig} from '../parsing/index.js';
import {ContainedLaneReadFileStore, LaneConfigProjectionReader, type LaneReadFileStore} from '../read/index.js';
import type {StatusLane} from './statusLaneTypes.js';

const MAX_STATE_BYTES = 1024;

export interface StatusObserverProjectionOptions {
    readonly files?: LaneReadFileStore;
    readonly now?: () => Date;
    readonly currentUser?: () => string;
}

/** Reads what the lane observer left for an operator: its session, its phase, and its guarded launches. */
export class StatusObserverProjection {
    private readonly files: LaneReadFileStore;
    private readonly now: () => Date;
    private readonly currentUser: () => string;

    constructor(options: StatusObserverProjectionOptions = {}) {
        this.files = options.files ?? new ContainedLaneReadFileStore();
        this.now = options.now ?? (() => new Date());
        this.currentUser = options.currentUser ?? (() => userInfo().username);
    }

    /** `null` when the lane keeps no agent. The watcher itself reports settings it cannot use. */
    project(lane: StatusLane, prefix: string | null, sessionNames: readonly string[] | null): StatusObserverView | null {
        const config = prefix === null ? null : this.config(lane);
        if (prefix === null || config === null || !config.agent) return null;
        const osUser = config.osUser ?? this.currentUser();
        const session = watchObserverSessionName(prefix, lane.slug, osUser);
        return {
            role: 'observer', session, osUser, present: sessionNames === null ? null : sessionNames.includes(session),
            phase: this.phase(lane.laneDir), launch: 'managed'
        };
    }

    /** Guard fields are supplementary, so an unreadable edge file leaves them empty. */
    edges(laneDir: string): readonly DispatchEdge[] {
        return foldDispatchEdges(this.read(laneDir, DISPATCH_EDGES_PATH, MAX_DISPATCH_EDGES_BYTES));
    }

    private phase(laneDir: string): StatusObserverView['phase'] {
        const state = parseWatchObserverState(this.read(laneDir, WATCH_OBSERVER_STATE_PATH, MAX_STATE_BYTES));
        return state === null || this.now().getTime() - Date.parse(state.at) > WATCH_OBSERVER_STATE_FRESH_MS ? 'unknown' : state.phase;
    }

    private config(lane: StatusLane): WatchObserverConfig | null {
        try {
            return parseWatchObserverConfig(new LaneConfigProjectionReader(this.files)
                .read(lane.laneDir, lane.controlHome, lane.manifest).config);
        } catch {
            return null;
        }
    }

    private read(laneDir: string, path: string, maximum: number): string {
        try { return this.files.readOptional(laneDir, path, maximum) ?? ''; } catch { return ''; }
    }
}
