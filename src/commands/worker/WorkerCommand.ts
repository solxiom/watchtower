import {BaseCommand} from '@nirvana/base/cli/basic';
import type {Command} from '@nirvana/base/cli/contracts';
import {WorkerEventWriter} from '../../foundation/lane/index.js';
import {presentReadCommand} from '../shared/readCommandPresenter.js';
import {parseWorkerEventOptions} from './workerEventOptions.js';

export default class WorkerCommand extends BaseCommand implements Command {
    name = 'worker';
    description = 'Append a durable worker lifecycle event.';
    usage = 'worker event append --type=<type> --role=<role> --batch=<id> --session=<id> [--commits=<json>]';
    group = 'basic';
    keywords = ['worker', 'event', 'append'];
    constructor(private readonly writer = new WorkerEventWriter()) { super(); }
    async run(): Promise<void> {
        const options = parseWorkerEventOptions(this.args);
        const data = await this.writer.append({cwd: this.originalCwd, workspace: options.workspace, lane: options.lane,
            environment: process.env}, options.event);
        presentReadCommand('worker event append', data, options);
    }
}
