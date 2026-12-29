/** Follows an accepted batch whose commits are not published yet, over the passes of one attachment. */
import type {WatchAcceptReport} from '../accept/watchAcceptContracts.js';
import type {OpenPublications} from '../accept/unpublishedAccepts.js';
import {PUBLISH_BLOCKED} from '../accept/nonInteractivePublication.js';
import type {AdvanceCode, AdvancePublication} from './laneAdvanceContracts.js';

/** Passes a publication may stay unfinished before it needs a person. */
const PATIENCE = 2;

const NOTHING_OPEN: OpenPublications = {reports: [], recordReadable: true};

export interface PublicationState {
    /** `null` when the record of open publications cannot be read and none was known before. */
    readonly publication: AdvancePublication | null;
    readonly codes: readonly AdvanceCode[];
}

export class PublicationWatch {
    private readonly passes = new Map<string, number>();
    /** What the durable record last proved to be open. */
    private recorded: readonly WatchAcceptReport[] = [];

    /** `open` is `null` when nothing durable could be read; what it last proved then still stands. */
    observe(accepts: readonly WatchAcceptReport[], open: OpenPublications | null = NOTHING_OPEN): PublicationState | null {
        this.recorded = open?.reports ?? this.recorded;
        const reported = new Set(accepts.map(({eventId}) => eventId));
        const state = this.judge([...accepts, ...this.recorded.filter(({eventId}) => !reported.has(eventId))]);
        return open?.recordReadable === true ? state
            : {publication: state?.publication ?? null, codes: [...state?.codes ?? [], 'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN']};
    }

    private judge(accepts: readonly WatchAcceptReport[]): PublicationState | null {
        const open = accepts.filter(({status}) => status === 'publication-pending' || status === 'publication-escalated');
        for (const eventId of this.passes.keys()) if (!open.some((report) => report.eventId === eventId)) this.passes.delete(eventId);
        for (const {eventId} of open) this.passes.set(eventId, (this.passes.get(eventId) ?? 0) + 1);
        const worst = open.find(({status}) => status === 'publication-escalated') ?? open[0];
        if (worst === undefined) return null;
        const {eventId, batchId, status, reason, detail} = worst;
        const passes = this.passes.get(eventId) ?? 1;
        // A blocked push stays named when a later repository of the same accept fails for another reason.
        const blocked = reason === PUBLISH_BLOCKED || detail?.includes(PUBLISH_BLOCKED) === true;
        return {
            publication: {batchId, status, reason, passes},
            codes: [
                ...blocked ? ['WATCH_PUBLISH_INTERACTIVE_BLOCKED' as const] : [],
                ...status === 'publication-escalated' || passes > PATIENCE ? ['LIFECYCLE_ADVANCE_PUBLISH_STUCK' as const] : []
            ]
        };
    }
}
