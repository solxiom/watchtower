import type {CArgMap} from '@nirvana/base/cli/contracts';
import {parseWorkerArguments} from './workerArguments.js';

export function parseWorkerEventOptions(args: CArgMap) {
    const {get, ...options} = parseWorkerArguments(args, 'event append');
    return {
        ...options,
        event: {type: get('type'), role: get('role'), batch: get('batch'), session: get('session'), commits: get('commits')}
    };
}
