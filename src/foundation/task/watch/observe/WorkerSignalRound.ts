/**
 * Answers the signals of agents that stopped, at the start of an observed pass.
 *
 * A signal is settled in the journal only after its observation is recorded, so a
 * watcher that dies in between answers it again instead of losing it. One that was
 * answered but could not be settled is not answered twice by this attachment.
 */
import type {WorkerAgentSignalRecordV1} from '../../../../contracts/workerSignals.js';
import type {WatchObserverConfig} from '../../../parsing/index.js';
import type {BatchGovernance} from '../guard/batchGovernance.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {ObservationRecorder} from './ObservationRecorder.js';
import type {ObserverAutomation} from './ObserverAutomation.js';
import {noticeFinding} from './observeFinding.js';
import type {ObservedPass, WatchObservation} from './watchObserveContracts.js';
import {overdueFinding, owesOutcome, signalFinding} from './workerSignalFinding.js';
import type {WorkerSignalLooks} from './WorkerSignalLooks.js';

export interface WorkerSignalRoundOptions {
    /** The two things the observer may do with the signal journal. */
    readonly inbox: {
        pending(): readonly WorkerAgentSignalRecordV1[];
        /** Maps each answered signal to its observation. */
        settle(answered: ReadonlyMap<string, string>): Promise<void>;
    };
    readonly looks: Pick<WorkerSignalLooks, 'take'>;
    readonly governance: (batchId: string) => BatchGovernance;
    readonly recorder: Pick<ObservationRecorder, 'record'>;
    readonly automation: Pick<ObserverAutomation, 'signalled'>;
}

export interface SignalRoundRequest {
    readonly sink: WatchSink;
    readonly config: WatchObserverConfig;
    readonly pass: ObservedPass;
    readonly cancellation: AbortSignal;
}

interface AwaitedOutcome {
    readonly signal: WorkerAgentSignalRecordV1;
    readonly passes: number;
}

const MAX_SIGNALS = 8;

export class WorkerSignalRound {
    /** Answered signals the journal does not show as settled yet. */
    private readonly answered = new Map<string, string>();
    /** Announced outcomes per role and batch that no journal event has followed. */
    private readonly awaited = new Map<string, AwaitedOutcome>();
    private failing = false;

    constructor(private readonly options: WorkerSignalRoundOptions) {}

    async run(request: SignalRoundRequest): Promise<readonly WatchObservation[]> {
        const {inbox, recorder} = this.options;
        const records: WatchObservation[] = [];
        try {
            await this.checkAwaited(request, records);
            const waiting = inbox.pending().filter(({signalId}) => !this.answered.has(signalId)).slice(0, MAX_SIGNALS);
            for (const signal of waiting) {
                if (request.cancellation.aborted) break;
                await this.answer(request, signal, records);
            }
            if (this.answered.size > 0) await inbox.settle(this.answered);
            this.answered.clear();
            this.failing = false;
        } catch {
            if (this.failing || request.cancellation.aborted) return records;
            this.failing = true;
            const finding = noticeFinding('unknown', ['OBSERVE_SIGNALS_UNAVAILABLE'], 'The worker signal journal could not be read or updated.');
            records.push(recorder.record(request.sink, 'worker-signal', null, {finding, layer: 'rules', evidence: null}));
        }
        return records;
    }

    private async answer(request: SignalRoundRequest, signal: WorkerAgentSignalRecordV1, records: WatchObservation[]): Promise<void> {
        const {looks, recorder, automation} = this.options;
        const {sink, config, pass, cancellation} = request;
        const {seen, tmux, evidence} = await looks.take(signal, {config, passAt: pass.at, inFlight: pass.inFlight ?? [], cancellation});
        if (cancellation.aborted) return;
        const owes = this.owes(signal);
        if (owes) this.awaited.set(outcomeKey(signal), {signal, passes: this.awaited.get(outcomeKey(signal))?.passes ?? 0});
        const record = recorder.record(sink, 'worker-signal', signal.batchId ?? null, {
            finding: signalFinding(signal, seen, owes), layer: 'rules', evidence, signal: {record: signal, tmux}
        });
        this.answered.set(signal.signalId, record.observationId);
        records.push(record);
        await automation.signalled(sink, config, record, evidence);
    }

    /** One reminder per announcement; a later signal starts a new one. */
    private async checkAwaited({sink, config, cancellation}: SignalRoundRequest, records: WatchObservation[]): Promise<void> {
        for (const [key, {signal, passes}] of [...this.awaited]) {
            if (cancellation.aborted) return;
            if (this.owes(signal) && passes + 1 < config.signalEscalateAfter) {
                this.awaited.set(key, {signal, passes: passes + 1});
                continue;
            }
            this.awaited.delete(key);
            if (!this.owes(signal)) continue;
            const record = this.options.recorder.record(sink, 'worker-signal', signal.batchId ?? null, {
                finding: overdueFinding(signal), layer: 'rules', evidence: null, signal: {record: signal, tmux: null}
            });
            records.push(record);
            await this.options.automation.signalled(sink, config, record, null);
        }
    }

    /** A journal that cannot be read proves no missing outcome. */
    private owes(signal: WorkerAgentSignalRecordV1): boolean {
        try {
            return signal.batchId !== undefined && owesOutcome(signal, this.options.governance(signal.batchId));
        } catch {
            return false;
        }
    }
}

function outcomeKey({role, batchId}: WorkerAgentSignalRecordV1): string {
    return JSON.stringify([role, batchId]);
}
