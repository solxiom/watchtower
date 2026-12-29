/**
 * Tells the operator once about each distinct problem, through the channels the
 * lane chose.
 *
 * A problem is one launch (or batch, or the lane) with one set of rule codes. It
 * is reported again only after the batch was seen `ok` in between, or when its
 * codes change. A worker's signal is the exception: each one is a new request, and
 * it is answered once because the signal journal settles it. An escalation is attempted once per problem and attachment,
 * whatever happens in between, because it asks for a durable effect.
 */
import {createHash} from 'node:crypto';
import type {DispatchEdge} from '../../../../contracts/watchDispatchEdges.js';
import type {WatchObserverNotify} from '../../../parsing/index.js';
import type {WatchSink} from '../WatchAttachment.js';
import {renderWatchAttention, type EscalationOutcome, type WatchAttention} from './watchAttentionContracts.js';
import {OBSERVE_RULE_CODES, type ObserveCode, type WatchObservation} from './watchObserveContracts.js';

export interface AttentionNotifierOptions {
    readonly append: (record: WatchAttention) => void;
    /** Must settle for every outcome; its text is built from closed codes only. */
    readonly escalate: (reason: string) => Promise<EscalationOutcome>;
    readonly clock: {now(): Date};
    readonly ids: {nextAttentionId(): string};
}

export class AttentionNotifier {
    /** The problem last reported for each batch; `null` is the lane itself. */
    private readonly reported = new Map<string | null, string>();
    private readonly escalated = new Set<string>();

    constructor(private readonly options: AttentionNotifierOptions) {}

    /** The batch is fine again, so the same problem would be news. */
    settle(batchId: string | null): void {
        this.reported.delete(batchId);
    }

    async notify(sink: WatchSink, mode: WatchObserverNotify, observation: WatchObservation, edge: DispatchEdge | null): Promise<void> {
        const problem = problemKey(observation);
        if (mode === 'off') return;
        if (!isRequest(observation)) {
            if (this.reported.get(observation.batchId) === problem) return;
            this.reported.set(observation.batchId, problem);
        }
        const {laneId, batchId, observationId, session, codes, summary, recommendedOperatorSteps, workerSignal} = observation;
        const subject = () => ({
            schemaVersion: 1 as const, attentionId: this.options.ids.nextAttentionId(), at: this.options.clock.now().toISOString(),
            laneId, batchId, dispatchEdgeId: edge?.edgeId ?? null, dispatcherRef: edge?.dispatcherRef ?? null,
            source: workerSignal === undefined ? 'observation' as const : 'worker-signal' as const, signalId: workerSignal?.signalId ?? null
        });
        if (mode !== 'escalate') {
            this.emit(sink, {...subject(), event: 'attention', observationId, session, codes, summary, recommendedOperatorSteps, notifyChannel: null});
        }
        if (mode === 'log' || this.escalated.has(problem)) return;
        this.escalated.add(problem);
        const reasonText = escalationReason(observation);
        this.emit(sink, {...subject(), event: 'escalation', reasonText, outcome: await this.options.escalate(reasonText)});
    }

    /** A report that cannot be written still reaches the terminal. */
    private emit(sink: WatchSink, record: WatchAttention): void {
        try { this.options.append(record); } catch { /* The line below still carries the whole record. */ }
        sink.write(renderWatchAttention(record));
    }
}

/** Closed text, so an operator can author the matching authorization in advance. */
export function escalationReason({batchId, codes}: Pick<WatchObservation, 'batchId' | 'codes'>): string {
    return `wt watch attention: ${batchId ?? 'lane'}: ${ruleCodes(codes).join(' ') || 'MODEL_FINDING'}`;
}

/** A model may name the same problem differently each time, so its codes do not make a new one. */
function problemKey({dispatchEdgeId, batchId, codes}: WatchObservation): string {
    return createHash('sha256').update(JSON.stringify([dispatchEdgeId, batchId, ruleCodes(codes)]), 'utf8').digest('hex');
}

/** The agent itself asked, instead of a look finding the batch in a state that may last. */
function isRequest({workerSignal, codes}: WatchObservation): boolean {
    return workerSignal !== undefined && codes.some((code) => code.startsWith('SIGNAL_'));
}

function ruleCodes(codes: readonly ObserveCode[]): readonly string[] {
    return codes.filter((code) => OBSERVE_RULE_CODES.some((rule) => rule === code)).sort();
}
