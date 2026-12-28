/**
 * Bounds and redacts captured pane text before anything reads it.
 *
 * Pane text is untrusted: a worker, or a file it printed, chose the words. Only
 * the hash, a line count, and one short line leave the process on stdout; the
 * redacted tail goes to the rules and, when configured, to the model layer.
 */
import {createHash} from 'node:crypto';
import {boundedLine, type PaneEvidenceRef} from './watchObserveContracts.js';

export interface PaneTail {
    /** Redacted text of at most the configured size. */
    readonly text: string;
    readonly ref: PaneEvidenceRef;
}

const MAX_LAST_LINE = 120;
/** Box drawing and block elements that terminal interfaces put around text. */
const FRAME = /[\u2500-\u259F]/gu;
const LABELLED_SECRET = /\b([\w-]{0,64}(?:token|secret|password|api[_-]?key|credential|authorization))(["']?\s*[:=]\s*)(?:bearer\s+)?\S+/giu;
const BARE_SECRET = /\b(?:sk|pk|ghp|gho|ghs|github_pat|glpat|xox[abps]|AKIA|eyJ)[-_A-Za-z0-9.]{12,}/gu;
const BEARER = /\bbearer\s+\S+/giu;

export function paneTail(captured: string, maxBytes: number): PaneTail {
    // Redacted before it is cut, so a cut cannot separate a secret from its label.
    const readable = redact(captured.replace(FRAME, ' ')).split('\n').map((line) => line.trimEnd()).join('\n').trim();
    const text = lastBytes(readable, maxBytes);
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    return {text, ref: {
        sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
        lines: lines.length,
        lastLine: boundedLine(lines.at(-1) ?? '', MAX_LAST_LINE)
    }};
}

function redact(value: string): string {
    return value.replace(BEARER, 'bearer [redacted]').replace(LABELLED_SECRET, '$1$2[redacted]').replace(BARE_SECRET, '[redacted]');
}

/** A character split by the cut is dropped instead of being decoded as a replacement. */
function lastBytes(value: string, maximum: number): string {
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length <= maximum) return value;
    let start = bytes.length - maximum;
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1;
    return bytes.subarray(start).toString('utf8');
}
