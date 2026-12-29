/**
 * Reads the two routing tables of a lane's `model-plan.md`. Pure.
 *
 * The plan is prose for people, so this takes only what is unambiguous: one
 * section per role, one table in it, and one row for the batch. It returns the
 * row's own words; what they launch is decided by `coordinator/endpoints.json`.
 */
import {WatchDispatchRefusal} from '../../dispatch/watchDispatchContracts.js';

export type PlanRole = 'implementer' | 'reviewer';

export interface PlannedRow {
    readonly accounts: readonly string[];
    readonly model: string;
}

const SECTIONS: Readonly<Record<PlanRole, {readonly heading: RegExp; readonly account: RegExp}>> = {
    implementer: {heading: /^#{1,6}\s+implementer routing\b/iu, account: /^default implementer$/iu},
    reviewer: {heading: /^#{1,6}\s+reviewer routing\b/iu, account: /^reviewer account$/iu}
};
const MODEL_COLUMN = /^model\b/iu;
const HEADING = /^#{1,6}\s/u;
const MAX_LINES = 5000;

export function readPlannedRow(markdown: string, role: PlanRole, batchId: string): PlannedRow {
    const [header, , ...rows] = tableOf(markdown, role);
    const column = (name: string, pattern: RegExp): number => {
        const matches = header.flatMap((cell, index) => pattern.test(plainText(cell)) ? [index] : []);
        if (matches.length !== 1) throw unplanned(`The ${role} table of model-plan.md has no single ${name} column.`);
        return matches[0];
    };
    const batch = column('Batch', /^batch$/iu);
    const account = column('account', SECTIONS[role].account);
    const model = column('model', MODEL_COLUMN);
    const matches = rows.filter((row) => plainText(row[batch] ?? '') === batchId);
    if (matches.length !== 1) throw unplanned(`The ${role} table of model-plan.md has ${matches.length} rows for ${batchId}.`);
    const [row] = matches;
    return {accounts: accountsOf(row[account] ?? ''), model: planModelText(row[model] ?? '')};
}

/** The comparable form of a model cell: no emphasis, one space, lower case. */
export function planModelText(cell: string): string {
    return plainText(cell).toLowerCase();
}

function tableOf(markdown: string, role: PlanRole): readonly (readonly string[])[] {
    const lines = markdown.split('\n');
    if (lines.length > MAX_LINES) throw unplanned('model-plan.md is too long to be read as a plan.');
    const starts = lines.flatMap((line, index) => SECTIONS[role].heading.test(line) ? [index] : []);
    if (starts.length !== 1) throw unplanned(`model-plan.md has ${starts.length} "${role} routing" sections.`);
    const section = lines.slice(starts[0] + 1);
    const end = section.findIndex((line) => HEADING.test(line));
    const body = end === -1 ? section : section.slice(0, end);
    const first = body.findIndex(isRow);
    const table = first === -1 ? [] : body.slice(first);
    const after = table.findIndex((line) => !isRow(line));
    const rows = after === -1 ? table : table.slice(0, after);
    if (rows.length < 3 || (after !== -1 && table.slice(after).some(isRow))) {
        throw unplanned(`The "${role} routing" section of model-plan.md does not hold exactly one table.`);
    }
    return rows.map((line) => line.trim().replace(/^\||\|$/gu, '').split('|').map((cell) => cell.trim()));
}

function isRow(line: string): boolean {
    return line.trimStart().startsWith('|');
}

function accountsOf(cell: string): readonly string[] {
    const quoted = [...cell.matchAll(/`([^`]+)`/gu)].map(([, alias]) => alias.trim());
    return quoted.length > 0 ? quoted : [plainText(cell)];
}

function plainText(cell: string): string {
    return cell.replace(/[*`]/gu, '').replace(/\s+/gu, ' ').trim();
}

export function unplanned(message: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('ADVANCE_ROUTE_UNPLANNED', message);
}
