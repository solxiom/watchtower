/**
 * Collects what the rules judge about one batch in flight: its current route,
 * the worker's own durable outcome, and its tmux session as the watching account
 * sees it. Every read is bounded and nothing is written.
 */
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {readWorkerEventJournal} from '../../../gitAcceptance/index.js';
import {workerSessionName} from '../dispatch/watchDispatchLaunch.js';
import type {BatchEvidence, SessionEvidence} from './observeRules.js';
import {readRouteEvidence} from './observeRoute.js';
import {paneTail} from './paneEvidence.js';

export interface ObserveEvidenceOptions {
    readonly laneDir: string;
    readonly laneSlug: string;
    readonly tmuxPrefix: () => string;
    /** Two read-only tmux questions, answered for the watching account. */
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    readonly panes: {captureVisiblePane(session: string): Promise<string>};
}

export class ObserveEvidenceReader {
    constructor(private readonly options: ObserveEvidenceOptions) {}

    async read(batchId: string, tailBytes: number): Promise<BatchEvidence> {
        const {laneDir, laneSlug, tmuxPrefix} = this.options;
        const session = workerSessionName(tmuxPrefix(), batchId);
        return {
            laneSlug, batchId, session, outcomeReported: outcomeReported(laneDir, batchId),
            route: readRouteEvidence(laneDir, batchId), tmux: await this.inspect(session, tailBytes)
        };
    }

    private async inspect(session: string, tailBytes: number): Promise<SessionEvidence> {
        const {sessions, panes} = this.options;
        try {
            if (!(await sessions.listSessionNames()).includes(session)) return {state: 'absent'};
            return {state: 'captured', pane: paneTail(await panes.captureVisiblePane(session), tailBytes)};
        } catch {
            return {state: 'unreadable'};
        }
    }
}

/** A worker that recorded its outcome may end its session. An unreadable journal reports nothing. */
function outcomeReported(laneDir: string, batchId: string): boolean {
    try {
        return readWorkerEventJournal(laneDir, nodeEffectFileSystem).some(({type, payload}) =>
            payload.role === 'implementer' && payload.batch === batchId && (type === 'handoff' || type === 'blocked'));
    } catch {
        return false;
    }
}
