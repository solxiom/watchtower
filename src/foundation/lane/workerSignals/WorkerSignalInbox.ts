/**
 * The watcher's side of the signal journal: what still waits, and what was
 * answered. Reading takes no lock, so a lane without signals costs one file read.
 */
import type {WorkerAgentSignalRecordV1} from '../../../contracts/workerSignals.js';
import {readSettledSignals, replaceSignals, withSignalLock} from './workerSignalJournal.js';

export class WorkerSignalInbox {
    constructor(private readonly laneDir: string, private readonly clock: {now(): Date}) {}

    /** Oldest first. Of pending signals that say exactly the same, only the newest is returned. */
    pending(): readonly WorkerAgentSignalRecordV1[] {
        const waiting = readSettledSignals(this.laneDir).filter(({status}) => status === 'pending');
        const newest = new Map(waiting.map((signal) => [said(signal), signal.sequence]));
        return waiting.filter((signal) => newest.get(said(signal)) === signal.sequence);
    }

    /** Every signal that was answered or repeated by an answered one, oldest first. */
    settled(): readonly WorkerAgentSignalRecordV1[] {
        return readSettledSignals(this.laneDir).filter(({status}) => status !== 'pending');
    }

    /**
     * Marks each answered signal with the observation that answered it. An older pending
     * signal that an answered one repeats becomes `superseded`.
     */
    async settle(answered: ReadonlyMap<string, string>): Promise<void> {
        await withSignalLock(this.laneDir, () => {
            const records = readSettledSignals(this.laneDir);
            const drainedAt = this.clock.now().toISOString();
            const newest = new Map(records.filter(({signalId}) => answered.has(signalId)).map((record) => [said(record), record]));
            const next = records.map((record): WorkerAgentSignalRecordV1 => {
                if (record.status !== 'pending') return record;
                const own = answered.get(record.signalId);
                if (own !== undefined) return {...record, status: 'drained', drainedAt, observePassId: own};
                const by = newest.get(said(record));
                return by === undefined || by.sequence < record.sequence ? record
                    : {...record, status: 'superseded', drainedAt, observePassId: answered.get(by.signalId)};
            });
            if (next.some((record, index) => record !== records[index])) replaceSignals(this.laneDir, next);
        });
    }
}

/** Everything an agent stated except its correlation, which only names one emission. */
function said({role, batchId, session, reason, message}: WorkerAgentSignalRecordV1): string {
    return JSON.stringify([role, batchId, session, reason, message]);
}
