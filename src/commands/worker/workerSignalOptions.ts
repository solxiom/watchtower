import type {CArgMap} from '@nirvana/base/cli/contracts';
import {parseWorkerArguments, readWorkerMessage} from './workerArguments.js';

export function parseWorkerSignalOptions(args: CArgMap) {
    const {get, ...options} = parseWorkerArguments(args, 'signal emit');
    return {
        ...options,
        signal: {
            role: get('role'), batchId: get('batch'), session: get('session'), reason: get('reason'),
            message: readWorkerMessage(get('message')), correlationId: get('correlation')
        }
    };
}
