/**
 * An operator's side of a dispatch lane: committed reviewer records, a routes
 * document, and the authorizer over the same lane the watcher fixture dispatches.
 */
import {mkdirSync, rmSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {
    AcceptanceSubject, DispatchAuthorizeRequest, RemainingGate
} from '../../../../src/foundation/task/watch/authorize/dispatchAuthorizationContracts.js';
import {WatchDispatchAuthorizer} from '../../../../src/foundation/task/watch/authorize/WatchDispatchAuthorizer.js';
import {CAPSULE, DispatchLane, ROUTE, ROUTES} from './watchDispatchFixture.js';
import {NOW} from '../../proposal/support/proposalFixtures.js';

export const JOURNAL = 'coordinator/journal/coordinator-events.jsonl';

/** What a reviewer adds to the subject the lane reports. */
export function reviewerDocument(subject: AcceptanceSubject, overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        schemaVersion: 1, verdict: 'accept', reviewerRole: 'reviewer', independent: true, reviewerSessionId: 'review-1',
        ...subject, ...overrides
    });
}

export class AuthorizeLane extends DispatchLane {
    now = NOW;
    gates: readonly RemainingGate[] = [];
    readonly indexRecord = join(this.repo, 'acceptance', 'index.json');
    readonly projectionRecord = join(this.repo, 'acceptance', 'projection.json');
    readonly operatorRoutes = join(this.root, 'routes.json');

    constructor() {
        super();
        rmSync(dirname(join(this.laneDir, CAPSULE)), {recursive: true});
        rmSync(join(this.laneDir, ROUTES));
        mkdirSync(join(this.laneDir, 'coordinator', 'journal'), {recursive: true});
        this.write(join(this.laneDir, JOURNAL), '');
        this.writeRecords();
        this.writeOperatorRoutes([ROUTE]);
    }

    writeRecords(index: Record<string, unknown> = {}, projection: Record<string, unknown> = {}, commit = true): void {
        const subjects = this.authorizer().subjects();
        this.write(this.indexRecord, reviewerDocument(subjects.index, index));
        this.write(this.projectionRecord, reviewerDocument(subjects.projection, projection));
        if (commit) this.commit('acceptance');
    }

    writeOperatorRoutes(routes: readonly unknown[]): void {
        this.write(this.operatorRoutes, JSON.stringify({schemaVersion: 1, routes}));
    }

    authorizer(): WatchDispatchAuthorizer {
        return new WatchDispatchAuthorizer({
            context: this.context, indexId: 'index-1', pack: this.pack, policyVersion: () => 'shipping-v1',
            checkouts: () => new Map([['repo', this.repo]]), remainingGates: async () => this.gates,
            clock: {now: () => new Date(this.now)}
        });
    }

    request(overrides: Partial<DispatchAuthorizeRequest> = {}): DispatchAuthorizeRequest {
        return {
            batchId: 'B1', endpoints: [{endpointId: 'ep-1', capacityPoolId: 'pool-1'}], routesPath: this.operatorRoutes,
            acceptance: {index: this.indexRecord, projection: this.projectionRecord}, expiresInHours: 24, apply: true, ...overrides
        };
    }

    authorize(overrides: Partial<DispatchAuthorizeRequest> = {}) {
        return this.authorizer().authorize(this.request(overrides));
    }
}
