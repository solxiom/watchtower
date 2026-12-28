/** Production wiring of the lane observer from an already validated preflight result. */
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {LaneRuntimeBaseEnvironment} from '../../../../contracts/taskRuntime.js';
import {NirvanaTmuxObserver} from '../../../observation/index.js';
import {LaneConfigProjectionReader} from '../../../read/index.js';
import {TmuxPaneReader, ToollessClaudeEndpoint} from '../../../runtime/index.js';
import type {WatchPreflightResult} from '../WatchPreflight.js';
import {ObservationRecorder} from './ObservationRecorder.js';
import {ObserveEvidenceReader} from './ObserveEvidenceReader.js';
import {ObserveModelReader} from './ObserveModelReader.js';
import {parseObserveConfig} from './observeConfig.js';
import {appendObservation} from './observeJournal.js';
import {WatchLaneObserver} from './WatchLaneObserver.js';

export function createWatchLaneObserver(
    {lane}: WatchPreflightResult, {path, home}: LaneRuntimeBaseEnvironment
): WatchLaneObserver {
    const {laneDir, laneId, slug} = lane;
    const laneConfig = () => new LaneConfigProjectionReader().read(laneDir, lane.controlHome, lane.manifest).config;
    return new WatchLaneObserver({
        config: () => parseObserveConfig(laneConfig()),
        evidence: new ObserveEvidenceReader({
            laneDir, laneSlug: slug, tmuxPrefix: () => laneConfig().TMUX_PREFIX,
            sessions: new NirvanaTmuxObserver({cwd: laneDir, path}), panes: new TmuxPaneReader({cwd: laneDir, path})
        }),
        model: new ObserveModelReader(new ToollessClaudeEndpoint({cwd: laneDir, path, home})),
        recorder: new ObservationRecorder({
            laneId, append: (observation) => { appendObservation(laneDir, observation); },
            clock: {now: () => new Date()}, ids: {nextObservationId: () => randomUUID()}
        }),
        pause: async (milliseconds, signal) => { await delay(milliseconds, undefined, {signal}).catch(() => undefined); }
    });
}
