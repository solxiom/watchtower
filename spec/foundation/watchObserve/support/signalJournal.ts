/** Writes the journal and cursor lines the signal emitter would write. */
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
    WORKER_AGENT_SIGNAL_CURSOR_PATH, WORKER_AGENT_SIGNAL_JOURNAL_PATH, type WorkerAgentSignalRecordV1, type WorkerSignalInput
} from '../../../../src/contracts/workerSignals.js';
import type {WatchLaneObserver} from '../../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import {ObservedLane, SESSION} from './observedLane.js';

export const signalUuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

export class SignalledLane extends ObservedLane {
    observing!: WatchLaneObserver;
    stop: () => Promise<void> = async () => undefined;
    private count = 0;

    constructor() {
        super();
        this.settings = {WATCH_OBSERVER: 'on', WATCH_OBSERVER_EVERY: '96'};
        this.route('gpt-5.6-luna');
        this.launched();
        this.attach();
    }

    attach(): void {
        this.observing = this.observer();
        this.stop = this.observing.start({write: (line) => { this.lines.push(line); }});
    }

    /** A new process: nothing but the lane's files is carried over. */
    async restart(): Promise<void> {
        await this.stop();
        this.attach();
    }

    signal(reason: WorkerSignalInput['reason'], change: Partial<WorkerSignalInput> = {}): string {
        const signalId = signalUuid(this.count);
        const record: WorkerAgentSignalRecordV1 = {
            schemaVersion: 1, sequence: this.count++, signalId, emittedAt: this.clock.now().toISOString(),
            role: 'implementer', batchId: 'MSP-01', session: SESSION, reason, ...change, status: 'pending'
        };
        this.write(WORKER_AGENT_SIGNAL_JOURNAL_PATH, this.count === 1 ? '' : readFileSync(this.journalPath, 'utf8'));
        writeFileSync(this.journalPath, `${JSON.stringify(record)}\n`, {flag: 'a'});
        return signalId;
    }

    cursor(nextSequence: number, lastDrainedSequence: number): void {
        this.write(WORKER_AGENT_SIGNAL_CURSOR_PATH, JSON.stringify({schemaVersion: 1, nextSequence, lastDrainedSequence}));
    }

    journal(): readonly WorkerAgentSignalRecordV1[] {
        return readFileSync(this.journalPath, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as WorkerAgentSignalRecordV1);
    }

    answers() { return this.observations().filter(({trigger}) => trigger === 'worker-signal'); }

    see(inFlight: readonly string[] = ['MSP-01']): void {
        this.observing.afterPass({at: this.clock.now().toISOString(), inFlight, launched: null, reviews: []});
    }

    /** The chain takes a real lock and a real flock, so wait until the pass has settled. */
    async pass(inFlight?: readonly string[]): Promise<void> {
        this.see(inFlight);
        await this.idle();
    }

    async idle(): Promise<void> {
        await this.observing.idle();
    }

    get journalPath(): string { return join(this.laneDir, WORKER_AGENT_SIGNAL_JOURNAL_PATH); }
}
