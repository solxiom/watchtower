/**
 * The durable `publication-partial` event (`docs/spec/coordinator-automation.md`
 * §13/§18): acceptance is recorded, and named repository pushes remain.
 *
 * Its `causationId` is the `accept` event, so one acceptance records it once and
 * a repeated poll recognizes it. The next poll queues it as a D3 trigger.
 */
import {join} from 'node:path';
import type {WorkerEventRecord} from '../../../../contracts/events.js';
import {nodeEffectFileSystem, type EffectClock, type EffectIdFactory} from '../../../effect/index.js';
import {parseJournal} from '../../../index/runtime/index.js';
import {nodeLaneMutationLock} from '../../../lane/coordinator/queue/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {canonicalJson} from '../../../schemaComposition/index.js';
import {WatchAcceptRefusal} from './watchAcceptContracts.js';

const COORDINATOR_JOURNAL = join('coordinator', 'journal', 'coordinator-events.jsonl');
const EVENT_TYPE = 'publication-partial';

export interface PendingPush {
    readonly repositoryId: string;
    readonly sha: string;
    readonly reason: string;
}

export function publicationPartialRecorded(laneDir: string, acceptEventId: string): boolean {
    const path = buildLaneFilePath(laneDir, COORDINATOR_JOURNAL);
    return nodeEffectFileSystem.fileExists(path)
        && parseJournal(path).events.some(({type, causationId}) => type === EVENT_TYPE && causationId === acceptEventId);
}

/** Appends under the lane lock, so the sequence it reads is the one it writes after. */
export function recordPublicationPartial(
    laneDir: string, accept: WorkerEventRecord, pending: readonly PendingPush[],
    deps: {readonly clock: EffectClock; readonly ids: EffectIdFactory}
): void {
    nodeLaneMutationLock(laneDir).withLaneLock(() => {
        if (publicationPartialRecorded(laneDir, accept.eventId)) return;
        const path = buildLaneFilePath(laneDir, COORDINATOR_JOURNAL);
        nodeEffectFileSystem.appendLine(path, canonicalJson({
            schemaVersion: 1, eventId: deps.ids.nextEventId(), type: EVENT_TYPE, sequence: nextSequence(path),
            at: deps.clock.now().toISOString(), laneId: accept.laneId, producer: 'watchtower-watch',
            correlationId: accept.eventId, causationId: accept.eventId, policyVersion: accept.policyVersion,
            batchId: accept.payload.batch,
            payload: {batchId: accept.payload.batch, pending: pending.map((push) => ({...push}))}
        }));
    });
}

function nextSequence(path: string): number {
    if (!nodeEffectFileSystem.fileExists(path)) return 0;
    const {events, partialTail} = parseJournal(path);
    if (partialTail) {
        throw new WatchAcceptRefusal('JOURNAL_CORRUPT_TAIL', 'The coordinator journal ends in a partial record; nothing was appended.');
    }
    return events.length;
}
