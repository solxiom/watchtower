/**
 * Prepares the next batch of a sealed pack after an accepted one
 * (`docs/spec/v1.md` §11.4, "Lane auto-advance").
 *
 * It decides nothing new. The ready set names the batch, the operator's policy
 * names the evidence and endpoints, `WatchDispatchAuthorizer` judges and writes
 * exactly as the operator's command does, and the dispatch stage spends the
 * result with every gate it always had. It runs on lane state, so a pass that was
 * interrupted is simply repeated.
 */
import {LaneAdvanceConfigError, type LaneAdvanceConfig} from '../../../parsing/index.js';
import type {OpenPublications} from '../accept/unpublishedAccepts.js';
import type {DispatchPhase} from '../dispatch/watchDispatchState.js';
import {WatchDispatchRefusal, wasOvertaken} from '../dispatch/watchDispatchContracts.js';
import {PublicationWatch, type PublicationState} from './PublicationWatch.js';
import type {AdvancePreparation, PreparedBatch} from './AdvancePreparation.js';
import {
    boundedText, type AdvanceCode, type AdvanceDecision, type AdvanceInput, type AdvancePause, type AdvanceReport, type LaneAdvance
} from './laneAdvanceContracts.js';

export interface LaneAdvanceStageOptions {
    /** Read on every pass, so an edit applies without a new attachment. */
    readonly config: () => LaneAdvanceConfig;
    readonly pause: () => AdvancePause | null;
    readonly hasAcceptedBatch: () => boolean;
    /** Accepted batches whose commits their remote does not provably have. Rejects when the durable record cannot be read. */
    readonly unpublished: () => Promise<OpenPublications>;
    readonly phase: (batchId: string) => DispatchPhase;
    readonly preparation: Pick<AdvancePreparation, 'prepare' | 'drift'>;
}

const LAUNCH_IN_DOUBT = 'ADVANCE_LAUNCH_IN_DOUBT';

type Step = Partial<AdvanceReport> & Pick<AdvanceReport, 'outcome'>;

export class LaneAdvanceStage implements LaneAdvance {
    private readonly publications = new PublicationWatch();

    constructor(private readonly options: LaneAdvanceStageOptions) {}

    /** Never throws: a stage that cannot answer holds the launch and says why. */
    async prepare(input: AdvanceInput): Promise<AdvanceDecision> {
        const publication = this.publications.observe(input.accepts, await this.options.unpublished().catch(() => null));
        const batchId = input.ready?.classification === 'unique' ? input.ready.candidateBatchIds[0] : null;
        try {
            const pause = this.options.pause();
            if (pause !== null) return {report: pausedReport(pause, batchId, publication), mayDispatch: false};
            const config = this.options.config();
            if (!config.enabled) {
                return {report: publication === null ? null : reportOf({outcome: 'off'}, null, publication), mayDispatch: true};
            }
            const step = await this.advance(config, input, batchId);
            // Resolving a launch in doubt starts nothing, so it continues while launches are off.
            const holds = step.outcome === 'held' || (!config.dispatch && step.reason !== LAUNCH_IN_DOUBT);
            // Read again: writing the authorization took time, and the operator may have paused meanwhile.
            const late = this.options.pause();
            if (late !== null) return {report: pausedReport(late, batchId, publication), mayDispatch: false};
            return {report: reportOf(step, batchId, publication), mayDispatch: !holds};
        } catch (error) {
            const paused = this.options.pause();
            if (paused !== null) return {report: pausedReport(paused, batchId, publication), mayDispatch: false};
            return {report: reportOf(failure(error), batchId, publication), mayDispatch: false};
        }
    }

    private async advance(config: LaneAdvanceConfig, {polled, ready}: AdvanceInput, batchId: string | null): Promise<Step> {
        if (batchId === null) return idle(ready === null ? 'ADVANCE_READY_SET_UNKNOWN' : `ADVANCE_READY_SET_${ready.classification.toUpperCase()}`);
        if (!polled) return idle('ADVANCE_POLL_UNAVAILABLE');
        const {hasAcceptedBatch, phase, preparation} = this.options;
        // The first launch of a pack is the operator's; from then on the lane advances itself.
        if (!hasAcceptedBatch()) return idle('ADVANCE_NO_ACCEPTED_BATCH');
        const earlier = phase(batchId);
        if (earlier === 'in-doubt') return idle(LAUNCH_IN_DOUBT);
        if (earlier === 'failed') {
            return {
                ...idle('ADVANCE_PREVIOUS_LAUNCH_FAILED'), codes: ['LIFECYCLE_ADVANCE_AUTHORIZE_FAILED'],
                detail: `A launch of ${batchId} failed. Only an operator may authorize another one.`
            };
        }
        const drift = config.packDrift === 'ignore' ? null : await preparation.drift(batchId);
        if (drift !== null && config.packDrift === 'block') return held('LIFECYCLE_ADVANCE_PACK_DRIFT', 'ADVANCE_PACK_DRIFT', drift);
        const prepared: PreparedBatch = await preparation.prepare(batchId, config);
        return {outcome: 'prepared', ...prepared, warnings: drift === null ? [] : [boundedText(drift)]};
    }
}

function pausedReport(paused: AdvancePause, batchId: string | null, publication: PublicationState | null): AdvanceReport {
    const codes: readonly AdvanceCode[] = batchId === null ? [] : ['LIFECYCLE_ADVANCE_PAUSED'];
    return reportOf({outcome: 'held', codes, reason: 'ADVANCE_PAUSED', detail: paused.reason, paused}, batchId, publication);
}

function reportOf(step: Step, batchId: string | null, publication: PublicationState | null): AdvanceReport {
    return {
        batchId, reason: null, detail: null, paused: null, authorization: null, routes: null, warnings: [], ...step,
        codes: [...publication?.codes ?? [], ...step.codes ?? []], publication: publication?.publication ?? null
    };
}

function idle(reason: string): Step {
    return {outcome: 'idle', reason};
}

function held(code: AdvanceCode, reason: string, detail: string): Step {
    return {outcome: 'held', codes: [code], reason, detail: boundedText(detail)};
}

function failure(error: unknown): Step {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof LaneAdvanceConfigError) return held('LIFECYCLE_ADVANCE_AUTHORIZE_FAILED', 'ADVANCE_CONFIG_INVALID', message);
    const reason = error instanceof WatchDispatchRefusal ? error.reason : 'ADVANCE_LANE_STATE_INVALID';
    if (wasOvertaken(reason)) return {outcome: 'held', reason, detail: boundedText(message)};
    const route = reason === 'ADVANCE_ROUTE_UNPLANNED' || reason.startsWith('WATCH_DISPATCH_ROUTE_');
    return held(route ? 'LIFECYCLE_ADVANCE_ROUTE_UNPLANNED' : 'LIFECYCLE_ADVANCE_AUTHORIZE_FAILED', reason, message);
}
