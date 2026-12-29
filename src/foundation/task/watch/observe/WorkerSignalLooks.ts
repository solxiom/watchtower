/**
 * Looks at the session of an agent that signalled, without a model. When that
 * session is the one its batch waits for, the look is the ordinary batch look, so
 * the lifecycle rules apply too. Any other session is only read.
 */
import type {WorkerAgentSignalRecordV1} from '../../../../contracts/workerSignals.js';
import type {BatchEvidence, SessionEvidence} from './batchEvidence.js';
import type {BatchLooks, LookRequest} from './BatchLooks.js';
import {noticeFinding} from './observeFinding.js';
import {judgeSession} from './observeRules.js';
import {paneTail} from './paneEvidence.js';
import type {ObserveFinding} from './watchObserveContracts.js';

export interface WorkerSignalLooksOptions {
    readonly batches: Pick<BatchLooks, 'take'>;
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    readonly panes: {captureVisiblePane(session: string): Promise<string>};
}

export interface SignalLook {
    readonly seen: ObserveFinding;
    readonly tmux: SessionEvidence;
    /** `null` when the signalling session is not the one its batch waits for. */
    readonly evidence: BatchEvidence | null;
}

export type SignalLookRequest = Pick<LookRequest, 'config' | 'passAt' | 'cancellation'> & {readonly inFlight: readonly string[]};

const SEEN: Readonly<Record<SessionEvidence['state'], string>> = {
    captured: 'Its session is open.', absent: 'Its session does not exist.', unreadable: 'tmux gave no answer about its session.'
};

export class WorkerSignalLooks {
    constructor(private readonly options: WorkerSignalLooksOptions) {}

    async take(signal: WorkerAgentSignalRecordV1, {inFlight, config, passAt, cancellation}: SignalLookRequest): Promise<SignalLook> {
        const {batchId, session} = signal;
        if (batchId !== undefined && inFlight.includes(batchId)) {
            const {finding, evidence} = await this.options.batches.take({
                config: {...config, model: null}, trigger: 'worker-signal', batchId, passAt, reviewRefusal: null, cancellation
            });
            if (evidence?.session === session) return {seen: finding, tmux: evidence.tmux, evidence};
        }
        const tmux = await this.read(session, config.tailBytes);
        const {verdict, codes} = judgeSession(tmux);
        // Nobody waits for this session, so its absence alone is no alarm.
        return {seen: noticeFinding(tmux.state === 'absent' ? 'unknown' : verdict, codes, SEEN[tmux.state]), tmux, evidence: null};
    }

    private async read(session: string, tailBytes: number): Promise<SessionEvidence> {
        const {sessions, panes} = this.options;
        try {
            if (!(await sessions.listSessionNames()).includes(session)) return {state: 'absent'};
            return {state: 'captured', pane: paneTail(await panes.captureVisiblePane(session), tailBytes)};
        } catch {
            return {state: 'unreadable'};
        }
    }
}
