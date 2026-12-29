/** The observer's report. Nothing reads it back. */
import {appendLaneLine} from '../laneReportFile.js';
import {WATCH_OBSERVE_JOURNAL_PATH, type WatchObservation} from './watchObserveContracts.js';

export function appendObservation(laneDir: string, observation: WatchObservation): void {
    appendLaneLine(laneDir, WATCH_OBSERVE_JOURNAL_PATH, observation);
}
