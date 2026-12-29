/** Follows an accepted batch whose commits are not published yet, over the passes of one attachment. */
import type {WatchAcceptReport} from '../accept/watchAcceptContracts.js';
import {PUBLISH_BLOCKED} from '../accept/nonInteractivePublication.js';
import type {AdvanceCode, AdvancePublication} from './laneAdvanceContracts.js';

/** Passes a publication may stay unfinished before it needs a person. */
const PATIENCE = 2;

export interface PublicationState {
    readonly publication: AdvancePublication;
    readonly codes: readonly AdvanceCode[];
}

export class PublicationWatch {
    private readonly passes = new Map<string, number>();

    observe(accepts: readonly WatchAcceptReport[]): PublicationState | null {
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
