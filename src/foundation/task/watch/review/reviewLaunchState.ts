import {readFileSync, writeFileSync} from 'node:fs';
import {buildLaneFilePath} from '../../../paths/index.js';
import {unboundReviewSessionName} from '../../../status/statusBatchEvidence.js';
import {nodeLaneMutationLock} from '../../../lane/coordinator/queue/index.js';
import {readReviewerRoute} from './readReviewerRoute.js';

const RELATIVE = 'state/review-auto-launch.json';

interface Document {
    readonly schemaVersion: 1;
    readonly byBatch: Readonly<Record<string, string>>;
    /** Absent for a launch that an older release recorded. */
    readonly sessionByBatch: Readonly<Record<string, string>>;
}

export function readLaunchedHandoff(laneDir: string, batchId: string): string | null {
    const doc = readDocument(laneDir);
    return doc?.byBatch[batchId] ?? null;
}

/** The session the watcher launched for exactly this handoff, live or not. */
export function launchedReviewSession(laneDir: string, tmuxPrefix: string, batchId: string, handoffEventId: string): string | null {
    const doc = readDocument(laneDir);
    if (doc?.byBatch[batchId] !== handoffEventId) return null;
    const recorded = doc.sessionByBatch[batchId];
    if (recorded !== undefined) return recorded;
    const osUser = readReviewerRoute(laneDir, batchId)?.osUser;
    return osUser === undefined ? null : unboundReviewSessionName(tmuxPrefix, batchId, osUser);
}

export function recordLaunchedHandoff(laneDir: string, batchId: string, handoffEventId: string, session: string): void {
    const lock = nodeLaneMutationLock(laneDir);
    lock.withLaneLock(() => {
        const current = readDocument(laneDir) ?? {schemaVersion: 1 as const, byBatch: {}, sessionByBatch: {}};
        const next: Document = {
            schemaVersion: 1, byBatch: {...current.byBatch, [batchId]: handoffEventId},
            sessionByBatch: {...current.sessionByBatch, [batchId]: session}
        };
        writeFileSync(buildLaneFilePath(laneDir, RELATIVE), `${JSON.stringify(next)}\n`, 'utf8');
    });
}

function readDocument(laneDir: string): Document | null {
    try {
        const value: unknown = JSON.parse(readFileSync(buildLaneFilePath(laneDir, RELATIVE), 'utf8'));
        const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
        if (record.schemaVersion !== 1 || typeof record.byBatch !== 'object' || record.byBatch === null) return null;
        const sessions = typeof record.sessionByBatch === 'object' && record.sessionByBatch !== null ? record.sessionByBatch : {};
        return {schemaVersion: 1, byBatch: record.byBatch as Record<string, string>, sessionByBatch: sessions as Record<string, string>};
    } catch {
        return null;
    }
}