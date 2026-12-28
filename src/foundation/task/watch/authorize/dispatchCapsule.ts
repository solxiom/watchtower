/**
 * Composes the capsule bytes for one batch. Pure apart from the lane state that
 * `overlayLiveState` reads, so the same lane, inputs, and time give the same bytes.
 */
import type {ValidationContext} from '../../../proposal/index.js';
import {formattedCanonicalJson, isJsonValue, semanticDigest} from '../../../schemaComposition/index.js';
import {failedDispatchKeys, overlayLiveState} from '../dispatch/watchDispatchState.js';
import type {SubjectLane} from './acceptanceSubjects.js';
import type {AttestedEndpoint} from './dispatchAuthorizationContracts.js';
import type {PredecessorState, ReviewerRecords} from './reviewerAcceptance.js';

const HOUR_MS = 3_600_000;

export interface CapsuleInput {
    readonly lane: SubjectLane;
    readonly batchId: string;
    readonly policyVersion: string;
    readonly endpoints: readonly AttestedEndpoint[];
    readonly records: ReviewerRecords;
    readonly predecessors: PredecessorState;
    readonly expiresInHours: number;
}

export function composeCapsule(input: CapsuleInput, now: Date): string {
    const {lane, batchId, endpoints, records} = input;
    const {packSealId, manifestDigest} = lane.pack.identity;
    const state = capsuleState(input, now);
    const evidenceRefs = [records.index, records.projection].map(({digest}) => `acceptance:${digest}`);
    // A launch that provably failed is retried only under a new proposal, so its key changes the identity.
    const identity = semanticDigest({
        laneId: lane.laneId, batchId, packSealId, manifestDigest, snapshotDigest: state.laneState.snapshotDigest, evidenceRefs,
        endpoints: endpoints.map((endpoint) => ({...endpoint})), failed: [...failedDispatchKeys(lane.laneDir, batchId)]
    });
    const proposalId = `dispatch-${batchId}-${identity.slice('sha256:'.length, 'sha256:'.length + 16)}`;
    const capsule: unknown = {
        schemaVersion: 1,
        proposal: {
            schemaVersion: 1, cycleId: proposalId, proposalId, type: 'select-ready-batch',
            snapshotDigest: state.laneState.snapshotDigest,
            expiresAt: new Date(now.getTime() + input.expiresInHours * HOUR_MS).toISOString(),
            evidenceRefs, body: {batchId}, requestedEffects: [{effect: 'dispatch-batch'}]
        },
        currentState: {
            ...state, journalState: {completedIdempotencyKeys: []}, operatorSession: null, packAuthorSessionId: null,
            envelope: {...state.envelope, evidenceRefs}
        }
    };
    if (!isJsonValue(capsule)) throw new TypeError('dispatch capsule was not JSON-serializable');
    return formattedCanonicalJson(capsule);
}

/**
 * Holds, claims, and completed effects are left empty: the watcher adds the live
 * ones at every judgement, and one recorded here would outlive its release. The
 * zero budget grants nothing.
 */
function capsuleState(input: CapsuleInput, now: Date): ValidationContext {
    const {lane, endpoints} = input;
    const {packSealId, manifestDigest} = lane.pack.identity;
    const pending = Object.fromEntries([...lane.pack.batches.keys()].map((batchId) => [batchId, {batchId, status: 'pending'}]));
    const draft: ValidationContext = {
        laneId: lane.laneId, policyVersion: input.policyVersion, now: now.toISOString(), origin: 'M0-system', decisionClass: 'M0',
        envelope: {
            // No decision endpoint took part, so the binding claims only the lowest capability.
            permittedProposalTypes: ['select-ready-batch'], evidenceRefs: [], packSealId, manifestDigest, endpointCapabilityClass: 'C2'
        },
        laneState: {snapshotDigest: '', batches: pending}, packIndex: {packSealId, activeSeal: packSealId, manifestDigest},
        journalState: {completedIdempotencyKeys: new Set()},
        routingPolicy: {activeEndpointPool: endpoints.map(({endpointId}) => endpointId)},
        activeClaims: [], activeHolds: [],
        budgetState: {laneWideGrantedTokens: 0, laneWideCeilingTokens: 0, protectedReserveTokens: 0},
        endpointState: endpoints.map((endpoint) => ({...endpoint})),
        acceptedAmendments: {}, admittedRevisions: {}, worktreeSyncRecords: {}, originalAssignments: {}, ...input.predecessors
    };
    const {batches} = overlayLiveState(draft, {
        laneDir: lane.laneDir, laneId: lane.laneId, batchId: input.batchId, pack: lane.pack, now
    }).laneState;
    const statuses = Object.fromEntries(Object.values(batches).map(({batchId, status}) => [batchId, status]));
    const snapshotDigest = semanticDigest({laneId: lane.laneId, packSealId, manifestDigest, batches: statuses});
    return {...draft, laneState: {snapshotDigest, batches}};
}
