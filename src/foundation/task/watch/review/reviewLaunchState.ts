import {readFileSync, writeFileSync} from 'node:fs';
import {buildLaneFilePath} from '../../../paths/index.js';
import {nodeLaneMutationLock} from '../../../lane/coordinator/queue/index.js';

const RELATIVE = 'state/review-auto-launch.json';

interface Document {
    readonly schemaVersion: 1;
    readonly byBatch: Readonly<Record<string, string>>;
}

export function readLaunchedHandoff(laneDir: string, batchId: string): string | null {
    const doc = readDocument(laneDir);
    return doc?.byBatch[batchId] ?? null;
}

export function recordLaunchedHandoff(laneDir: string, batchId: string, handoffEventId: string): void {
    const lock = nodeLaneMutationLock(laneDir);
    lock.withLaneLock(() => {
        const current = readDocument(laneDir) ?? {schemaVersion: 1 as const, byBatch: {}};
        const next: Document = {schemaVersion: 1, byBatch: {...current.byBatch, [batchId]: handoffEventId}};
        writeFileSync(buildLaneFilePath(laneDir, RELATIVE), `${JSON.stringify(next)}\n`, 'utf8');
    });
}

function readDocument(laneDir: string): Document | null {
    try {
        const value: unknown = JSON.parse(readFileSync(buildLaneFilePath(laneDir, RELATIVE), 'utf8'));
        const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
        if (record.schemaVersion !== 1 || typeof record.byBatch !== 'object' || record.byBatch === null) return null;
        return {schemaVersion: 1, byBatch: record.byBatch as Record<string, string>};
    } catch {
        return null;
    }
}