/**
 * Reads the input box of an agent CLI from a styled tmux screen. Pure.
 *
 * Recorded from Claude Code 2.1.358 and Codex 0.180.0: the box lies between two rules
 * over the whole width of the pane. Its first row starts with the prompt sign, every
 * other row with two blank columns. A submitted message stands above the box in the same
 * form, with a blank row after it. Whatever differs in one point is no box, so a dialog, a
 * list that scrolled, a draft, or a CLI that was never recorded is never taken for a free input.
 *
 * Text is recognized in one row only. Where it takes several, the screen does not tell a
 * row that the CLI broke from a line break that a person typed.
 */
import type {WatchObserverAdapter} from '../../../contracts/watchObserver.js';

export interface PaneScreen {
    /** `tmux capture-pane -e`: every row of the pane with its style sequences. */
    readonly rows: readonly string[];
    readonly width: number;
    readonly cursorX: number;
    readonly cursorY: number;
}

interface Cell {
    readonly char: string;
    readonly dim: boolean;
}

const PROMPT_SIGN: Readonly<Record<WatchObserverAdapter, string | null>> = {claude: '❯', 'codex-cli': '›', 'opencode-cli': null};
/** The sign and one blank. */
const INPUT_COLUMN = 2;
const RULE = /^─+$/u;
const BUSY = 'esc to interrupt';
/** Where Codex says that it works; Claude says so below the box. */
const BUSY_ROWS_ABOVE = 6;
const STYLE = /\u001b\[([0-9;:]*)m/uy;

interface InputBox {
    /** The index of its upper rule. */
    readonly top: number;
    readonly rows: readonly Row[];
}

type Row = readonly Cell[];

/**
 * Whether the box is free: one row, the cursor right after the sign, and nothing behind it
 * but the CLI's hint, which it draws dim. A draft is not dim, also when its writer moved the
 * cursor back to its start.
 */
export function isInputEmpty(adapter: WatchObserverAdapter, screen: PaneScreen): boolean {
    const box = inputBox(adapter, cellsOf(screen.rows), screen);
    return box?.rows.length === 1 && screen.cursorX === INPUT_COLUMN
        && box.rows[0].slice(INPUT_COLUMN).every(({char, dim}) => dim || isBlank(char));
}

/** Whether the agent is answering. What is typed meanwhile is queued, and nothing on the screen proves that it was taken. */
export function isBusy(adapter: WatchObserverAdapter, screen: PaneScreen): boolean {
    const box = inputBox(adapter, cellsOf(screen.rows), screen);
    return box === null || screen.rows.slice(Math.max(0, box.top - BUSY_ROWS_ABOVE)).some((row) => row.includes(BUSY));
}

/**
 * Whether the box holds exactly `line`, in one row and with the cursor at its end. The sign that a
 * CLI shows for a paste names no text, so it never counts.
 */
export function inputHolds(adapter: WatchObserverAdapter, screen: PaneScreen, line: string): boolean {
    const box = inputBox(adapter, cellsOf(screen.rows), screen);
    return box?.rows.length === 1 && isTextOf(box.rows[0], line) && screen.cursorX === INPUT_COLUMN + line.length;
}

/**
 * Whether the conversation above the box shows `line`, in one row, as a whole message that was
 * submitted. A padded row after the blank one could be its next paragraph.
 */
export function showsSubmitted(adapter: WatchObserverAdapter, screen: PaneScreen, line: string): boolean {
    const rows = cellsOf(screen.rows);
    const box = inputBox(adapter, rows, screen);
    if (box === null) return false;
    return rows.slice(0, box.top).some((row, at) => {
        const [after, ...others] = rows.slice(at + 1, box.top + 1);
        const next = others.find((other) => !isBlankRow(other));
        return isPromptRow(adapter, row) && isTextOf(row, line) && isBlankRow(after) && next !== undefined && !isPadded(next);
    });
}

/** The box around the cursor. `null` unless its rules, sign, and padding are all there. */
function inputBox(adapter: WatchObserverAdapter, rows: readonly Row[], {width, cursorY}: PaneScreen): InputBox | null {
    const isRule = (row: Row): boolean => row.length === width && RULE.test(textOf(row));
    const top = rows.slice(0, cursorY).map(isRule).lastIndexOf(true);
    const below = rows.slice(cursorY).findIndex(isRule);
    if (top === -1 || below < 1) return null;
    const [first, ...others] = rows.slice(top + 1, cursorY + below);
    return isPromptRow(adapter, first) && others.every(isPadded) ? {top, rows: [first, ...others]} : null;
}

/** tmux leaves out blanks at the end of a row. In the box, the cursor proves them. */
function isTextOf(row: Row, line: string): boolean {
    return textOf(row.slice(INPUT_COLUMN)).trimEnd() === line.trimEnd();
}

/** How many characters both CLIs show in one row for certain. A row that is full to the last column was never recorded. */
export function inputRoom(width: number): number {
    return Math.max(0, width - INPUT_COLUMN - 3);
}

function isPromptRow(adapter: WatchObserverAdapter, row: readonly Cell[]): boolean {
    const sign = PROMPT_SIGN[adapter];
    return sign !== null && row[0]?.char === sign && (row[1] === undefined || isBlank(row[1].char));
}

function isPadded(row: Row): boolean {
    return row.slice(0, INPUT_COLUMN).every(({char}) => isBlank(char));
}

function isBlankRow(row: Row): boolean {
    return row.every(({char}) => isBlank(char));
}

/** Styles carry over from one row to the next. */
function cellsOf(rows: readonly string[]): readonly (readonly Cell[])[] {
    let dim = false;
    return rows.map((row) => {
        const cells: Cell[] = [];
        for (let at = 0; at < row.length;) {
            STYLE.lastIndex = at;
            const style = STYLE.exec(row);
            if (style !== null) {
                dim = dimAfter(style[1], dim);
                at += style[0].length;
                continue;
            }
            const char = String.fromCodePoint(row.codePointAt(at) ?? 0);
            cells.push({char, dim});
            at += char.length;
        }
        return cells;
    });
}

function dimAfter(sequence: string, before: boolean): boolean {
    let dim = before;
    const codes = sequence.split(';').map((code) => code === '' ? 0 : Number(code));
    for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index];
        // A color carries numbers of its own: `38;5;n` or `38;2;r;g;b`.
        if (code === 38 || code === 48 || code === 58) index += codes[index + 1] === 5 ? 2 : 4;
        else if (code === 0 || code === 22) dim = false;
        else if (code === 2) dim = true;
    }
    return dim;
}

function textOf(row: readonly Cell[]): string {
    return row.map(({char}) => char).join('');
}

function isBlank(char: string): boolean {
    return /^\s$/u.test(char);
}
