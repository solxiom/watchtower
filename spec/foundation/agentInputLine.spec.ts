/** The input box of both agent CLIs, in the form recorded from a real tmux pane. */
import {inputHolds, inputRoom, isBusy, isInputEmpty, showsSubmitted, type PaneScreen} from '../../src/foundation/runtime/tmuxPane/agentInputLine.js';

const WIDTH = 100;
const RULE = '─'.repeat(WIDTH);
const LINE = '{"cardId":"ab12cd34","card":"attention","s":["msp-batch-00","msp-batch-01"]}';

/** The box with these rows below the conversation, and the cursor at the end of its text. */
function box(input: readonly string[], {above = [' \u001b[2mearlier\u001b[0m', ''], below = ['  status'], ...cursor}: Partial<PaneScreen> & {above?: string[]; below?: string[]} = {}): PaneScreen {
    return {
        rows: [...above, `\u001b[38;5;244m${RULE}\u001b[39m`, ...input, `\u001b[38;5;244m${RULE}\u001b[39m`, ...below], width: WIDTH,
        cursorX: (input.at(-1) ?? '').length, cursorY: above.length + input.length, ...cursor
    };
}
/** What one message looks like after somebody added a line break in it, or in a narrow window. */
const broken = (at: number) => [`❯ ${LINE.slice(0, at)}`, `  ${LINE.slice(at)}`];

describe('agent input line', () => {
    it('is empty with a dim hint or nothing after the sign', () => {
        for (const input of ['❯\u00a0\u001b[2mTry "refactor x"\u001b[0m', '❯\u00a0', '❯']) expect(isInputEmpty('claude', box([input], {cursorX: 2}))).withContext(input).toBeTrue();
        for (const input of ['\u001b[1m\u001b[39m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m', '› \u001b[38;2;1;22;3;2mhint']) {
            expect(isInputEmpty('codex-cli', box([input], {cursorX: 2}))).withContext(input).toBeTrue();
        }
    });

    it('is not empty with a draft, whatever its words and wherever its cursor', () => {
        for (const input of ['\u001b[1m›\u001b[0m Explain this codebase', '\u001b[1m›\u001b[0m my draft', '\u001b[2m› dim\u001b[22m and not', '\u001b[38;5;2m› colored']) {
            for (const cursorX of [2, 10]) expect(isInputEmpty('codex-cli', box([input], {cursorX}))).withContext(input).toBeFalse();
        }
        expect(isInputEmpty('claude', box(['❯\u00a0\u001b[2mhint'], {cursorX: 6}))).toBeFalse();
        // Drafts of several lines, with the cursor on an empty one or on one that looks like the prompt.
        for (const input of [['❯ ', '  second line'], ['❯ my draft', '  '], ['❯ my draft', '❯ '], ['❯ ', '']]) {
            for (const row of input.keys()) expect(isInputEmpty('claude', box(input, {cursorX: 2, cursorY: 3 + row}))).withContext(input.join('|')).toBeFalse();
        }
    });

    it('needs both rules over the whole width around the cursor', () => {
        const {rows, ...cursor} = box(['❯ '], {cursorX: 2});
        expect(isInputEmpty('claude', {rows, ...cursor})).toBeTrue();
        for (const index of [2, 4]) for (const other of ['', `${RULE.slice(4)}`, `── ↑ 3 more ${RULE.slice(12)}`, ` ${RULE.slice(1)}`]) {
            const changed = rows.map((row, at) => at === index ? other : row);
            expect(isInputEmpty('claude', {rows: changed, ...cursor})).withContext(`${index} ${other}`).toBeFalse();
            const held = box([`❯ ${LINE.slice(0, 40)}`]);
            expect(inputHolds('claude', {...held, rows: held.rows.map((row, at) => at === index ? other : row)}, LINE.slice(0, 40))).toBeFalse();
        }
        expect(isInputEmpty('claude', {rows, ...cursor, cursorY: 9})).toBeFalse();
    });

    it('is not empty in a dialog, on a loading screen, in a shell, or for a CLI that was never recorded', () => {
        for (const input of ['❯ 1. Yes', '› 1. Yes', 'loading', '$ ', '> ', '']) {
            for (const adapter of ['claude', 'codex-cli', 'opencode-cli'] as const) expect(isInputEmpty(adapter, box([input], {cursorX: 2}))).withContext(input).toBeFalse();
        }
    });

    it('holds exactly the typed line in one row', () => {
        expect(inputHolds('claude', box([`❯\u00a0${LINE}`]), LINE)).toBeTrue();
        expect(inputHolds('codex-cli', box([`› ${LINE}`]), LINE)).toBeTrue();
        // tmux leaves the blank at the end of a piece out; the cursor shows it.
        expect(inputHolds('claude', box(['❯ one'], {cursorX: 6}), 'one ')).toBeTrue();
        expect(inputHolds('claude', box(['❯ one'], {cursorX: 5}), 'one ')).toBeFalse();
    });

    it('does not hold it in several rows, wherever they break, because a person may have broken them', () => {
        for (let at = 1; at < LINE.length; at += 1) {
            expect(inputHolds('claude', box(broken(at)), LINE)).withContext(String(at)).toBeFalse();
            expect(showsSubmitted('claude', box(['❯ '], {above: [...broken(at), '', '* Working', '']}), LINE)).withContext(String(at)).toBeFalse();
        }
        expect(inputHolds('claude', box(['❯ one', '  two']), 'one two')).toBeFalse();
    });

    it('does not hold it beside anything else, half typed, or in another form', () => {
        const typed = `❯ ${LINE}`;
        const others = [
            ['❯ unrelated draft', typed], [typed, '  more'], [typed, ''], ['❯ ', `  ${LINE}`], [`${typed}x`], [`❯ x${LINE}`], [typed.slice(0, -1)], [`  ${LINE}`], [`❯  ${LINE}`],
            ['❯ [Pasted text #12]'], [`❯ [Pasted Content ${LINE.length} chars]`], ['❯ 1. Yes'], ['❯ ']
        ];
        for (const input of others) expect(inputHolds('claude', box(input), LINE)).withContext(input.join('|')).toBeFalse();
        // The cursor stands elsewhere, so something invisible follows, or somebody is at work.
        for (const cursor of [{cursorX: 5}, {cursorX: typed.length + 1}]) expect(inputHolds('claude', box([typed], cursor), LINE)).toBeFalse();
        // Rows below the text, with the cursor put back to the end of the first one.
        for (const below of ['  more', '']) expect(inputHolds('claude', box([typed, below], {cursorX: typed.length, cursorY: 3}), LINE)).toBeFalse();
        for (const other of ['one  two', 'onetwo']) expect(inputHolds('claude', box([`❯ ${other}`]), 'one two')).withContext(other).toBeFalse();
    });

    it('was submitted when the conversation shows exactly that message', () => {
        const message = [`❯ ${LINE}`, ''];
        expect(showsSubmitted('claude', box(['❯ '], {above: ['', ...message, '* Working', '']}), LINE)).toBeTrue();
        // Nothing but the box may follow yet, also with a draft in it that has several rows.
        for (const input of [['❯ next draft'], ['❯ next', '  draft']]) expect(showsSubmitted('claude', box(input, {above: message}), LINE)).toBeTrue();
        const others = [
            ['', '* Working'], [`❯ ${LINE}`], [`❯ ${LINE}`, '  and more', ''], [...message, '  a second paragraph', ''], [...message, '', '  a third', '', '* Working'],
            [`❯ ${LINE}x`, ''], [`  ${LINE}`, ''], ['❯ other', ...message.map((row) => row.replace('❯', ' '))]
        ];
        for (const above of others) expect(showsSubmitted('claude', box(['❯ '], {above}), LINE)).withContext(above.join('|')).toBeFalse();
        // Still, or changed, in the box; or behind a dialog that has none.
        for (const input of [`❯ ${LINE}`, `❯ ${LINE}X`]) expect(showsSubmitted('claude', box([input]), LINE)).toBeFalse();
        expect(showsSubmitted('claude', box(['❯ draft', 'XXmore'], {above: message}), LINE)).toBeFalse();
        expect(showsSubmitted('claude', {rows: [...message, 'Trust this folder?', '❯ 1. Yes'], width: WIDTH, cursorX: 2, cursorY: 3}, LINE)).toBeFalse();
    });

    it('takes no first row of the screen for a box', () => {
        expect(isInputEmpty('claude', {rows: ['❯ ', RULE], width: WIDTH, cursorX: 2, cursorY: 0})).toBeFalse();
        expect(inputHolds('claude', {rows: ['❯ abc', RULE], width: WIDTH, cursorX: 5, cursorY: 0}, 'abc')).toBeFalse();
    });

    it('is busy while either CLI says so', () => {
        expect(isBusy('claude', box(['❯ ']))).toBeFalse();
        expect(isBusy('claude', box(['❯ '], {below: ['  auto mode on · esc to interrupt']}))).toBeTrue();
        expect(isBusy('codex-cli', box(['› '], {above: ['• Working (3s • esc to interrupt)', '']}))).toBeTrue();
        expect(isBusy('codex-cli', box(['› '], {above: ['press esc to interrupt', ...Array.from({length: 8}, () => 'text')]}))).toBeFalse();
    });

    it('has room for a card in the window it was started with, and for less in a narrow one', () => {
        expect([inputRoom(1_220) >= 1_200, inputRoom(100), inputRoom(3)]).toEqual([true, 95, 0]);
    });
});
