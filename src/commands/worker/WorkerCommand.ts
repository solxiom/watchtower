import {BaseCommand} from '@nirvana/base/cli/basic';
import type {Command} from '@nirvana/base/cli/contracts';
import {WorkerEventWriter, WorkerSignalEmitter} from '../../foundation/lane/index.js';
import {presentReadCommand} from '../shared/readCommandPresenter.js';
import {workerForm} from './workerArguments.js';
import {parseWorkerEventOptions} from './workerEventOptions.js';
import {parseWorkerSignalOptions} from './workerSignalOptions.js';

export default class WorkerCommand extends BaseCommand implements Command {
    name = 'worker';
    description = 'Append a durable worker lifecycle event, or signal that an agent stopped.';
    usage = 'worker event append --type=<type> --role=<role> --batch=<id> --session=<id> [--commits=<json>]'
        + ' | worker signal emit --role=<role> --batch=<id> --session=<id> --reason=<reason> [--message=<text>] [--correlation=<uuid>]';
    group = 'basic';
    keywords = ['worker', 'event', 'append', 'signal', 'emit'];
    constructor(private readonly writer = new WorkerEventWriter(), private readonly emitter = new WorkerSignalEmitter()) { super(); }
    async run(): Promise<void> {
        const form = workerForm(this.args);
        if (form === 'signal emit') {
            const options = parseWorkerSignalOptions(this.args);
            presentReadCommand('worker signal emit', await this.emitter.emit(this.query(options), options.signal), options);
            return;
        }
        const options = parseWorkerEventOptions(this.args);
        presentReadCommand('worker event append', await this.writer.append(this.query(options), options.event), options);
    }
    private query({workspace, lane}: {workspace?: string; lane?: string}) {
        return {cwd: this.originalCwd, workspace, lane, environment: process.env};
    }
}
