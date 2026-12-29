/** Appends the signal of one agent that stopped to the selected lane's signal journal. */
import {randomUUID} from 'node:crypto';
import {WatchtowerError} from '../../../contracts/errors.js';
import type {JsonObject} from '../../../contracts/types.js';
import {parseWorkerSignalInput, type WorkerAgentSignalRecordV1} from '../../../contracts/workerSignals.js';
import {RelevantLaneDiscovery, selectLane, type LaneSelectionContext, type RelevantLaneQuery} from '../../discovery/index.js';
import {appendSignal, readSettledSignals, withSignalLock, workerSignalError} from './workerSignalJournal.js';

export interface EmittedWorkerSignal extends JsonObject {
    readonly signalId: string;
    readonly sequence: number;
    readonly emittedAt: string;
    readonly pending: true;
}

export class WorkerSignalEmitter {
    constructor(private readonly discovery = new RelevantLaneDiscovery(),
        private readonly clock = () => new Date(), private readonly ids: () => string = randomUUID) {}

    /** While a signal with the same correlation is still pending, that signal is the answer. */
    async emit(query: RelevantLaneQuery & LaneSelectionContext, value: unknown): Promise<EmittedWorkerSignal> {
        const input = parseWorkerSignalInput(value);
        if (input === null) {
            throw workerSignalError('ERR_INVALID_ARGUMENT', 'Supply a known role and reason, a batch, a tmux session, and at most 512 '
                + 'characters of one-line message; the reason other needs a message, and a correlation is a UUID.');
        }
        const {laneDir} = selectLane(this.discovery.discover(query).lanes, query);
        try {
            return await withSignalLock(laneDir, () => {
                const history = readSettledSignals(laneDir);
                const known = input.correlationId === undefined ? undefined
                    : history.find(({status, correlationId}) => status === 'pending' && correlationId === input.correlationId);
                if (known !== undefined) return emitted(known);
                const record: WorkerAgentSignalRecordV1 = {
                    schemaVersion: 1, sequence: history.length, signalId: this.ids(), emittedAt: this.clock().toISOString(), ...input, status: 'pending'
                };
                appendSignal(laneDir, history, record);
                return emitted(record);
            });
        } catch (error) {
            if (error instanceof WatchtowerError) throw error;
            throw workerSignalError('ERR_INTEGRITY_FAILURE', 'Check access to the lane state files before retrying.');
        }
    }
}

function emitted({signalId, sequence, emittedAt}: WorkerAgentSignalRecordV1): EmittedWorkerSignal {
    return {signalId, sequence, emittedAt, pending: true};
}
