/**
 * The one judgement of a dispatch proposal: the capsule's state overlaid with
 * live lane facts, then `ProposalValidator`.
 *
 * The watcher spends a capsule and the operator command writes one. Both call
 * this, so a dry run cannot pass a capsule that the watcher would refuse on the
 * same lane state.
 */
import type {ProposalValidationResult} from '../../../../contracts/proposals.js';
import {ProposalValidator, type ValidationContext} from '../../../proposal/index.js';
import {WatchDispatchRefusal} from './watchDispatchContracts.js';
import {overlayLiveState, type LiveStateInput} from './watchDispatchState.js';

export interface DispatchJudgement {
    readonly state: ValidationContext;
    readonly validation: ProposalValidationResult;
}

export function judgeDispatch(proposal: unknown, capsule: ValidationContext, live: LiveStateInput): DispatchJudgement {
    const state = overlayLiveState(capsule, live);
    return {state, validation: new ProposalValidator().validateProposal(proposal, state)};
}

/** Reports the validator's own reason code. */
export function requireValid({valid, errors}: ProposalValidationResult): void {
    if (valid) return;
    const [first] = errors;
    throw new WatchDispatchRefusal(first.code, `${first.subject}: ${first.message}`);
}
