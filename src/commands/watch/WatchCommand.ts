import {BaseCommand} from '@nirvana/base/cli/basic';
import type {Command} from '@nirvana/base/cli/contracts';
import {WatchAttachment, WatchGuardService, WatchPreflight, createWatchMechanicalLoop} from '../../foundation/task/index.js';
import {parseWatchCommandOptions} from './watchCommandOptions.js';
import {nodeWatchCommandSink} from './watchCommandSink.js';

export default class WatchCommand extends BaseCommand implements Command {
    name = 'watch';
    description = 'Run the lane watcher in the foreground.';
    usage = 'watch [--workspace=<path>] [--lane=<slug-or-uuid>] [--initiative=<id>] [--no-color] | watch guard ack --edge=<id> [--workspace=<path>] [--lane=<slug-or-uuid>] [--initiative=<id>]';
    group = 'basic';
    keywords = ['watch', 'foreground', 'coordinator'];

    constructor(
        private readonly preflight: WatchPreflight = new WatchPreflight(),
        private readonly attachment: WatchAttachment = new WatchAttachment({sink: nodeWatchCommandSink}),
        private readonly guard: Pick<WatchGuardService, 'acknowledge'> = new WatchGuardService()
    ) { super(); }

    async run(): Promise<void> {
        const options = parseWatchCommandOptions(this.args);
        const query = {
            cwd: this.originalCwd, workspace: options.workspace, lane: options.lane,
            initiative: options.initiative, environment: process.env
        };
        if (options.acknowledgeEdge !== undefined) {
            const {edge, changed} = this.guard.acknowledge(query, options.acknowledgeEdge);
            nodeWatchCommandSink.write(changed ? `Released ${edge.edgeId}: ${edge.downstream.session} is no longer guarded.`
                : `${edge.edgeId} was already released (${edge.releaseReason ?? 'unknown'}).`);
            return;
        }
        const result = await this.preflight.run(query);
        const mechanics = createWatchMechanicalLoop(result, {path: process.env.PATH ?? '', home: process.env.HOME ?? ''}, process.env.SSH_AUTH_SOCK);
        await this.attachment.attach(result.lane, mechanics);
    }
}
