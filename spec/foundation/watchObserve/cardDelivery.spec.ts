/** A card counts as delivered only when the agent's conversation shows it: the real session adapter over a simulated tmux pane. */
import type {RuntimeProcessInvoker, RuntimeProcessOutcome, RuntimeProcessRequest} from '../../../src/foundation/runtime/leaf/runtimeProcessPorts.js';
import {ObserverAgentSession} from '../../../src/foundation/runtime/index.js';
import {removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {AGENT_SESSION} from './support/observedLane.js';
import {SignalledLane, signalUuid} from './support/signalJournal.js';

type OnEnter = 'submit' | 'break' | 'paragraph' | 'edit' | 'newline' | 'dialog' | 'clear';

/** One live pane of 1,220 columns whose CLI does on Enter what a spec says. */
class SimulatedPane implements RuntimeProcessInvoker {
    onEnter: OnEnter = 'submit';
    ours = true;
    enters = 0;
    draft: string[] = [''];
    private conversation: string[] = [];
    private dialog = false;

    async invoke({args}: RuntimeProcessRequest): Promise<RuntimeProcessOutcome> {
        const [, command] = args;
        if (command === 'send-keys') this.key(args);
        return {disposition: 'exited', exitCode: 0, signal: null, stderr: '', stdout: command === 'display-message' ? this.look() : ''};
    }

    /** A person cleans up. */
    reset(): void { this.draft = ['']; this.dialog = false; }

    private key(args: readonly string[]): void {
        if (args.at(-1) !== 'Enter') { this.draft = [`${this.draft[0]}${args.at(-1) ?? ''}`]; return; }
        this.enters += 1;
        if (this.onEnter === 'edit') this.draft = [`${this.draft[0]}X`];
        if (this.onEnter === 'newline') this.draft = [...this.draft, ''];
        if (this.onEnter === 'dialog') this.dialog = true;
        const [card] = this.draft;
        // `break`: somebody put a line break into the card just before Enter; `paragraph`: a text after it.
        if (this.onEnter === 'submit') this.conversation = [`❯ ${card}`, ''];
        if (this.onEnter === 'break') this.conversation = [`❯ ${card.slice(0, 30)}`, `  ${card.slice(30)}`, ''];
        if (this.onEnter === 'paragraph') this.conversation = [`❯ ${card}`, '', '  more', ''];
        if (!['edit', 'newline', 'dialog'].includes(this.onEnter)) this.draft = [''];
    }

    private look(): string {
        const rule = '─'.repeat(1_220);
        const box = this.draft.flatMap((line, index) => `${index === 0 ? '❯' : ' '} ${line}`);
        const rows = this.dialog ? ['Trust this folder?', '❯ 1. Yes'] : [...this.conversation, rule, ...box, rule, '  status'];
        const y = this.dialog ? 1 : this.conversation.length + box.length;
        return [`%1|1|1|0|0|${this.ours ? 1 : 0}|claude|${this.dialog ? 2 : box[box.length - 1].length}|${y}|1220|0`, ...rows].join('\n');
    }
}

describe('delivery of a card', () => {
    let lane: SignalledLane;
    let pane: SimulatedPane;
    beforeEach(async () => {
        lane = new SignalledLane();
        pane = new SimulatedPane();
        lane.terminal = new ObserverAgentSession({cwd: lane.laneDir, path: '', home: '', currentUser: 'kavan', processes: pane, settle: async () => undefined});
        Object.assign(lane.settings, {WATCH_OBSERVER_MODEL: 'cheap-1'});
        lane.sessions = [...lane.sessions ?? [], AGENT_SESSION];
        await lane.restart();
        await lane.pass();
    });
    afterEach(async () => { await lane.stop(); removeLaneDir(lane.laneDir); });
    const codes = () => lane.observations().flatMap((record) => record.codes);
    const through = () => (JSON.parse(lane.readText('state/watch-observer-outbox.json')) as {through: number}).through;

    it('is noted once the conversation shows it', async () => {
        lane.signal('question');
        await lane.pass();
        expect(through()).toBe(0);
        const {enters} = pane;
        await lane.restart();
        await lane.pass();
        await lane.pass();
        // The restarted watcher tells the lane's state again, and nothing after that.
        expect(pane.enters).toBe(enters + 1);
    });

    for (const onEnter of ['break', 'paragraph', 'edit', 'newline', 'dialog', 'clear'] as const) it(`is not noted when Enter led to: ${onEnter}, and is repeated later, also after a restart`, async () => {
        pane.onEnter = onEnter;
        lane.signal('question');
        await lane.pass();
        expect([lane.journal()[0].status, through()]).toEqual(['drained', -1]);
        expect(codes().filter((code) => code === 'OBSERVE_AGENT_UNCONFIRMED').length).toBe(1);
        pane.reset();
        const {enters} = pane;
        // Each card may cost a model turn, so the next one waits.
        await lane.pass();
        expect(pane.enters).toBe(enters);
        await lane.restart();
        pane.onEnter = 'submit';
        await lane.pass();
        expect([through(), pane.enters]).toEqual([0, enters + 1]);
    });

    it('reports a session of another launch also when the lane has nothing to tell', async () => {
        const {enters} = pane;
        await lane.pass();
        pane.ours = false;
        for (let turn = 0; turn < 3; turn += 1) await lane.pass();
        expect([pane.enters, codes().filter((code) => code === 'OBSERVE_AGENT_MISMATCH').length]).toEqual([enters, 1]);
    });

    it('is not tried on a session of another launch, which is reported once', async () => {
        pane.ours = false;
        lane.signal('question');
        const {enters} = pane;
        for (let turn = 0; turn < 3; turn += 1) await lane.pass();
        expect([pane.enters, through(), codes().filter((code) => code === 'OBSERVE_AGENT_MISMATCH').length]).toEqual([enters, -1, 1]);
        pane.ours = true;
        await lane.pass();
        expect([through(), signalUuid(0) === lane.journal()[0].signalId]).toEqual([0, true]);
    });
});
