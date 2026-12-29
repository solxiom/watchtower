import {view} from '@nirvana/base/utils/pretty';
import type {TerminalView} from '@nirvana/base/utils/pretty/contracts';
import stripAnsi from 'strip-ansi';
import type {LaneStatusV1, StatusBatchWorker, StatusObserverView} from '../../contracts/index.js';

export interface StatusRenderOptions {readonly noColor: boolean; readonly view?: TerminalView;}

const HEALTH_ACCENTS = {ok: 'green', complete: 'green', attention: 'yellow', invalid: 'red'} as const;
const PAD = 2;

/** Renders the operator dashboard; `--json` carries the same facts from the same result. */
export function renderLaneStatus(status: LaneStatusV1, options: StatusRenderOptions): string {
    const terminal = options.view ?? view();
    summary(terminal, status);
    progress(terminal, status);
    activeBatch(terminal, status);
    workers(terminal, status.batchWorkers, status.observer);
    observations(terminal, status);
    if (status.diagnostics !== null) {
        heading(terminal, 'Diagnostics');
        terminal.json(status.diagnostics);
        terminal.breaks();
    }
    const rendered = terminal.renderToString().trimEnd();
    return options.noColor ? stripAnsi(rendered) : rendered;
}

function summary(terminal: TerminalView, {lane, health, lifecycle, watcher, runtime, packIntegrity}: LaneStatusV1): void {
    const heartbeat = watcher.lastHeartbeatAt === null ? watcher.heartbeatStatus
        : `${watcher.heartbeatStatus}, last ${watcher.lastHeartbeatAt}`;
    terminal.infoBox({
        title: text(lane.slug), accent: HEALTH_ACCENTS[health.status], valueColor: 'white',
        rows: [
            ['initiative', text(lane.initiativeId)], ['health', health.status], ['lane', lifecycle.status],
            ['watcher', `${watcher.running ? 'running' : 'not running'} (heartbeat ${heartbeat})`],
            ['runtime', text(runtime.configured ?? 'unknown')], ['pack', packIntegrity.status]
        ]
    });
}

function progress(terminal: TerminalView, {batchProgress: {accepted, total, percent}}: LaneStatusV1): void {
    if (accepted === null || total === null || percent === null) {
        terminal.row('Pack progress: unavailable', {color: 'yellow'});
        terminal.breaks();
        return;
    }
    terminal.progressBar({title: `Pack progress ${accepted}/${total}`, value: percent, titleColor: 'cyan', padding: 0});
}

function activeBatch(terminal: TerminalView, {activeBatch: active, batches, batchWorkers}: LaneStatusV1): void {
    terminal.row('Active batch', {color: 'cyan'});
    if (active === null) {
        terminal.row('none', {pad: PAD, color: 'gray'});
    } else {
        terminal.row(text(active.title === null ? active.batchId : `${active.batchId}  ${active.title}`), {pad: PAD});
        terminal.property('phase', active.phase, {pad: PAD});
        const worker = preferredWorker(active, batchWorkers);
        if (worker !== undefined) {
            terminal.property('tmux', text(`${worker.session} (${worker.present === true ? 'alive' : worker.present === false ? 'not running' : presence(worker)})`), {pad: PAD});
            if (worker.present !== false) terminal.property('attach', text(attachCommand(worker)), {pad: PAD});
        }
    }
    const next = batches.filter(({batchId, phase}) => phase === 'ready' && batchId !== active?.batchId);
    terminal.property('ready next', text(next.map(({batchId}) => batchId).join(', ') || '—'), {pad: PAD});
}

function workers(terminal: TerminalView, entries: readonly StatusBatchWorker[], observer: StatusObserverView | null): void {
    heading(terminal, 'Managed workers');
    if (entries.length === 0 && observer === null) {
        terminal.row('none', {pad: PAD, color: 'gray'});
        return;
    }
    const rows = entries.map(worker => ({
        BATCH: text(worker.batchId), ROLE: worker.role as string, SESSION: text(worker.session), PRESENT: presence(worker),
        PHASE: worker.phase ?? '—', LAUNCH: worker.dispatchPhase ?? '—', GUARDED: guard(worker)
    }));
    terminal.table({padding: PAD, rows: observer === null ? rows : [...rows, {
        BATCH: '—', ROLE: observer.role, SESSION: text(observer.session),
        PRESENT: observer.present === null ? 'unknown' : observer.present ? 'yes' : 'no',
        PHASE: observer.phase, LAUNCH: observer.launch, GUARDED: '—'
    }]});
    if (observer !== null && observer.present !== false) {
        terminal.property('observer attach', text(`tmux attach -t =${observer.session}`), {pad: PAD});
    }
}

function guard({guarded, guardSince, guardStatus}: StatusBatchWorker): string {
    if (!guarded) return 'no';
    return text(`${guardStatus === 'attention' ? 'attention' : 'yes'}${guardSince === null ? '' : `, since ${guardSince}`}`);
}

function observations(terminal: TerminalView, {latestEvent, health, conflicts, relatedLanes, repositories}: LaneStatusV1): void {
    if (latestEvent !== null) {
        heading(terminal, 'Latest worker event');
        terminal.row(text(`${latestEvent.batch}  ${latestEvent.role} ${latestEvent.type}  ${latestEvent.at}`), {pad: PAD});
    }
    section(terminal, 'Warnings', health.warnings.map(({code, message}) => `${code}  ${message}`), 'yellow');
    section(terminal, 'Conflicts', conflicts.map(conflict => {
        const subject = conflict.kind === 'tmux-prefix' ? conflict.prefix
            : conflict.kind === 'proof-resource' ? conflict.resource : `${conflict.repository} ${conflict.paths.join(', ')}`;
        return `${conflict.kind}  ${subject}  (${conflict.lanes.join(' / ')})`;
    }), 'yellow');
    section(terminal, 'Related lanes', relatedLanes.map(({relation, laneId}) => `${relation}  ${laneId}`));
    section(terminal, 'Repositories', repositories.map(({id, access, path, branch}) =>
        `${id} @ ${path ?? 'unavailable'}  branch ${branch ?? 'unknown'}  (${access})`));
}

function section(terminal: TerminalView, title: string, lines: readonly string[], color = 'white'): void {
    if (lines.length === 0) return;
    heading(terminal, title);
    for (const line of lines) terminal.row(text(line), {pad: PAD, color});
}

function heading(terminal: TerminalView, title: string): void {
    terminal.breaks();
    terminal.row(title, {color: 'cyan'});
}

function preferredWorker(
    active: NonNullable<LaneStatusV1['activeBatch']>, workers: readonly StatusBatchWorker[]
): StatusBatchWorker | undefined {
    const forBatch = workers.filter(({batchId}) => batchId === active.batchId);
    if (active.phase === 'handoff' || active.phase === 'review') {
        return forBatch.find(({role}) => role === 'reviewer') ?? forBatch.find(({role}) => role === 'implementer');
    }
    return forBatch.find(({role}) => role === 'implementer');
}

function presence({present, osUser}: StatusBatchWorker): string {
    if (present === null) return osUser === null ? 'unknown' : text(`unknown, runs as ${osUser}`);
    return present ? 'yes' : 'no';
}

/** A session on another account's tmux server is reachable only as that account. */
function attachCommand({session, present, osUser}: StatusBatchWorker): string {
    const attach = `tmux attach -t ${session}`;
    return present === null && osUser !== null ? `sudo -iu ${osUser} ${attach}` : attach;
}

/** Pack titles and paths are project data, so they must not carry terminal control sequences. */
function text(value: string): string {
    return value.replace(/\p{Cc}/gu, '�');
}
