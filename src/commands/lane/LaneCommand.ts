import {BaseCommand} from '@nirvana/base/cli/basic';
import type {Command} from '@nirvana/base/cli/contracts';
import {LaneAdvanceService} from '../../foundation/task/index.js';
import {presentReadCommand} from '../shared/readCommandPresenter.js';
import {parseLaneAdvanceOptions} from './laneArguments.js';

export default class LaneCommand extends BaseCommand implements Command {
    name = 'lane';
    description = 'Pause, resume, or inspect how a lane advances by itself.';
    usage = 'lane advance pause --reason=<text> | lane advance resume | lane advance status | lane advance dry-run';
    group = 'basic';
    keywords = ['lane', 'advance', 'pause', 'resume', 'status', 'dry-run'];
    constructor(private readonly advance: Pick<LaneAdvanceService, 'run'> = new LaneAdvanceService()) { super(); }
    async run(): Promise<void> {
        const {request, workspace, lane, ...options} = parseLaneAdvanceOptions(this.args);
        const query = {cwd: this.originalCwd, workspace, lane, environment: process.env};
        presentReadCommand(`lane advance ${request.form}`, await this.advance.run(query, request), options);
    }
}
