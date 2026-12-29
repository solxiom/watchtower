/**
 * When the observer works: its steps run one after another beside the mechanical
 * pass, and the passes that come in meanwhile are joined into one that waits.
 */
import type {ObservedPass} from './watchObserveContracts.js';

/** What passes brought while earlier work was still running. One entry, however many passes that were. */
export interface WaitingPass {
    readonly pass: ObservedPass;
    readonly launched: readonly string[];
    readonly count: number;
}

export class ObserverTurns {
    private chain: Promise<void> = Promise.resolve();
    private pending = 0;
    private waiting: WaitingPass | null = null;

    /** `begin` adds the steps of one turn. */
    constructor(private readonly begin: (turn: WaitingPass) => void) {}

    offer(pass: ObservedPass): void {
        this.waiting = joined(this.waiting, pass);
        if (this.pending === 0) this.next();
    }

    /** Forgets the pass that waits, for an observer that was turned off. */
    discard(): void {
        this.waiting = null;
    }

    /** Steps never overlap and never reject into the mechanical pass. */
    add(step: () => Promise<void>): void {
        this.pending += 1;
        this.chain = this.chain.then(step).catch(() => undefined).finally(() => {
            this.pending -= 1;
            if (this.pending === 0) this.next();
        });
    }

    async idle(): Promise<void> {
        while (this.pending > 0) await this.chain;
    }

    private next(): void {
        const {waiting} = this;
        this.waiting = null;
        if (waiting !== null) this.begin(waiting);
    }
}

/** The latest pass is the state of the lane; what an earlier one launched must still be looked at. */
function joined(waiting: WaitingPass | null, pass: ObservedPass): WaitingPass {
    const launched = [...waiting?.launched ?? [], ...pass.launched === null ? [] : [pass.launched],
        ...pass.reviews.filter(({status}) => status === 'launched').map(({batchId}) => batchId)];
    const reviews = [...(waiting?.pass.reviews ?? []).filter(({batchId}) => !pass.reviews.some((review) => review.batchId === batchId)), ...pass.reviews];
    return {pass: {...pass, reviews}, launched: [...new Set(launched)], count: (waiting?.count ?? 0) + 1};
}
