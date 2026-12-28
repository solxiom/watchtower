import type {StatusBatchPhase, StatusBatchProgress, StatusBatchView, WorkerEventRecord} from '../../contracts/index.js';
import type {EffectJournalRecord} from '../../contracts/effects.js';
import {computeReadySet} from '../scheduling/index.js';
import {
    governingLaunch, isUnresolved, verifiedAcceptances,
    type StatusBatchEvidence, type StatusBatchGraph, type StatusBatchLaunch
} from './statusBatchEvidence.js';

/** One batch with the evidence behind its phase. */
export interface StatusRolledBatch {
    readonly batchId: string;
    /** `null` when only journals name the batch. */
    readonly title: string | null;
    readonly phase: StatusBatchPhase;
    readonly sinceEventId: string | null;
    readonly sinceAt: string | null;
    readonly launch: StatusBatchLaunch | null;
}

export interface StatusBatchRollupResult {
    readonly rows: readonly StatusRolledBatch[];
    readonly progress: StatusBatchProgress;
    /** The pack rollup; empty unless the index and the effect journal were both readable. */
    readonly views: readonly StatusBatchView[];
}

export interface StatusBatchRollupInput {
    readonly laneId: string;
    readonly evidence: StatusBatchEvidence;
    /** Worker events already qualified to this lane. */
    readonly events: readonly WorkerEventRecord[];
    readonly declaredBatch: string | null;
}

const UNAVAILABLE: StatusBatchProgress = Object.freeze({
    accepted: null, total: null, percent: null, derivation: 'unavailable'
});
const EVENT_PHASES: Readonly<Record<string, StatusBatchPhase>> = Object.freeze({
    blocked: 'blocked', handoff: 'handoff', accept: 'review', reject: 'review'
});

/** Derives every batch's phase from durable evidence; nothing is read from trackers or tmux. */
export class StatusBatchRollup {
    project({laneId, evidence, events, declaredBatch}: StatusBatchRollupInput): StatusBatchRollupResult {
        const {graph, effects} = evidence;
        // Without acceptance history an accepted batch is indistinguishable from an open one.
        if (effects === null) return {rows: [], progress: UNAVAILABLE, views: []};
        const accepted = verifiedAcceptances(effects);
        const ready = graph === null ? new Set<string>() : readyBatches(graph, laneId, new Set(accepted.keys()));
        const known = graph === null ? journaledBatches(effects, events, declaredBatch)
            : graph.batchIndex.map(({id, title}) => ({id, title}));
        const rows = [...known].sort((left, right) => left.id.localeCompare(right.id, 'en', {numeric: true}))
            .map(({id, title}): StatusRolledBatch => {
                const launch = governingLaunch(effects, id);
                return {batchId: id, title, launch, ...phaseOf(id, launch, {accepted, ready, events})};
            });
        if (graph === null) return {rows, progress: UNAVAILABLE, views: []};
        return {rows, progress: progressOf(rows), views: rows.map(({batchId, title, phase}) =>
            ({batchId, title: title ?? batchId, status: phase === 'accepted' ? 'accepted' : 'pending', phase}))};
    }
}

interface PhaseEvidence {
    readonly accepted: ReadonlyMap<string, EffectJournalRecord>;
    readonly ready: ReadonlySet<string>;
    readonly events: readonly WorkerEventRecord[];
}

type PhaseFacts = Pick<StatusRolledBatch, 'phase' | 'sinceEventId' | 'sinceAt'>;

function phaseOf(batchId: string, launch: StatusBatchLaunch | null, evidence: PhaseEvidence): PhaseFacts {
    const acceptance = evidence.accepted.get(batchId);
    if (acceptance !== undefined) return since('accepted', acceptance.eventId, acceptance.at);
    const event = latestEvent(evidence.events, batchId, launch);
    if (event !== undefined) return since(EVENT_PHASES[event.type], event.eventId, event.at);
    if (launch?.phase === 'verified') return since('dispatched', launch.eventId, launch.startedAt);
    const phase = evidence.ready.has(batchId) ? 'ready' : 'pending';
    return isUnresolved(launch) && launch !== null ? since(phase, launch.eventId, launch.startedAt) : since(phase, null, null);
}

function since(phase: StatusBatchPhase, sinceEventId: string | null, sinceAt: string | null): PhaseFacts {
    return {phase, sinceEventId, sinceAt};
}

function latestEvent(events: readonly WorkerEventRecord[], batchId: string,
    launch: StatusBatchLaunch | null): WorkerEventRecord | undefined {
    const from = launch === null || launch.phase === 'failed' ? Number.NEGATIVE_INFINITY : Date.parse(launch.startedAt);
    return events
        .filter(({at, payload}) => payload.batch === batchId && !(Date.parse(at) < from))
        .reduce<WorkerEventRecord | undefined>((latest, event) =>
            latest === undefined || event.sequence > latest.sequence ? event : latest, undefined);
}

/**
 * The watcher's own ready-set question: status has no evidence for endpoints,
 * capacity, or claims either, so those gates are supplied as open.
 */
function readyBatches(graph: StatusBatchGraph, laneId: string, acceptedBatchIds: ReadonlySet<string>): ReadonlySet<string> {
    const classes = [...new Set(graph.batchIndex.map(batch => batch.implementationReasoning))];
    return new Set(computeReadySet({
        ...graph, laneId, acceptedBatchIds, activeClaims: [], candidateBindings: [], activeBindings: [],
        endpointRoutes: classes.map(reasoningClass => ({reasoningClass, active: true})),
        capacityReserved: classes.map(reasoningClass => ({reasoningClass, available: true}))
    }).candidateBatchIds);
}

/** With no index, the batches the lane itself has recorded still have a phase, but never a pack total. */
function journaledBatches(effects: readonly EffectJournalRecord[], events: readonly WorkerEventRecord[],
    declaredBatch: string | null): readonly {readonly id: string; readonly title: null}[] {
    const ids = new Set([
        ...effects.filter(({payload}) => payload.effect === 'dispatch-batch' || payload.effect === 'record-acceptance')
            .flatMap(({payload}) => [...payload.targetIds]),
        ...events.map(({payload}) => payload.batch), ...(declaredBatch === null ? [] : [declaredBatch])
    ]);
    return [...ids].map(id => ({id, title: null}));
}

function progressOf(rows: readonly StatusRolledBatch[]): StatusBatchProgress {
    const total = rows.length;
    const accepted = rows.filter(({phase}) => phase === 'accepted').length;
    return {accepted, total, percent: total === 0 ? 0 : Math.round(100 * accepted / total), derivation: 'pack-index'};
}
