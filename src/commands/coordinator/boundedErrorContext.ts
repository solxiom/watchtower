import {MAX_CONTEXT_VALUE_LENGTH} from '../../contracts/index.js';

/**
 * Correction 01: an owner's `detail` is free text — it may carry a long path,
 * a nested remediation sentence, or a newline from a wrapped `Error.message`.
 * The error contract rejects an empty, over-long, or control-character context
 * value by throwing a raw `TypeError`, which would replace this boundary's
 * typed refusal with an unhandled crash — exactly the failure a packaged
 * `session list` against a malformed lane marker produced. Bounding the value
 * here keeps the refusal typed and its exit code derived from the reason.
 */
export function boundedErrorContext(value: string, fallback: string): string {
    const collapsed = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim();
    const text = collapsed.length > 0 ? collapsed : fallback;
    return text.length <= MAX_CONTEXT_VALUE_LENGTH ? text : `${text.slice(0, MAX_CONTEXT_VALUE_LENGTH - 1)}\u2026`;
}

