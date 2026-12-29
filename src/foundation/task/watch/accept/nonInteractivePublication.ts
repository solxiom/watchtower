/**
 * Runs `publish-commits` so that it can never wait for a person.
 *
 * ssh asks for a passphrase on the controlling terminal, not on stdin, so the
 * push runs without one and within a time limit. The operator's ssh-agent is
 * passed to this action alone. A lane runtime older than 0.1.7 drops that socket
 * and names no cause; its push then fails instead of asking.
 */
import type {LaneTaskInvocation, LaneTaskRunResult} from '../../../../contracts/taskRuntime.js';
import type {EffectTaskRunner} from '../../../effect/index.js';

const PUBLISH_ACTION = 'git.publish-commits';
/** Longer than the packaged leaf's own limit, so that one normally ends first. */
const TIME_LIMIT_MS = 120_000;

export const PUBLISH_BLOCKED = 'WATCH_PUBLISH_INTERACTIVE_BLOCKED';
export const PUBLISH_TIMED_OUT = 'WATCH_PUBLISH_TIMED_OUT';

export interface PublicationPolicy {
    /** `WATCH_LANE_PUBLISH_NON_INTERACTIVE`, read for every push. */
    readonly nonInteractive: () => boolean;
    readonly sshAuthSock?: string;
    readonly timeLimitMs?: number;
}

export interface PublicationRunner extends EffectTaskRunner {
    /** Why the last push of this repository failed, when that is known. */
    cause(repositoryId: string): string | null;
}

export function publicationRunner(runner: EffectTaskRunner, policy: PublicationPolicy): PublicationRunner {
    const causes = new Map<string, string>();
    return {
        cause: (repositoryId) => causes.get(repositoryId) ?? null,
        run: async (invocation) => {
            if (invocation.actionId !== PUBLISH_ACTION) return await runner.run(invocation);
            const repositoryId = invocation.context.activeRepositoryId ?? '';
            causes.delete(repositoryId);
            const limited = policy.nonInteractive();
            const result = await runner.run(prepared(invocation, policy, limited));
            const cause = causeOf(result, limited);
            if (cause !== null) causes.set(repositoryId, cause);
            return result;
        }
    };
}

function prepared(invocation: LaneTaskInvocation, {sshAuthSock, timeLimitMs}: PublicationPolicy, limited: boolean): LaneTaskInvocation {
    const {context, cancellation} = invocation;
    const limit = AbortSignal.timeout(timeLimitMs ?? TIME_LIMIT_MS);
    return {
        ...invocation,
        context: sshAuthSock === undefined || sshAuthSock === '' ? context
            : {...context, baseEnvironment: {...context.baseEnvironment, sshAuthSock}},
        ...limited ? {withoutTerminal: true, cancellation: cancellation === undefined ? limit : AbortSignal.any([cancellation, limit])} : {}
    };
}

function causeOf(result: LaneTaskRunResult, limited: boolean): string | null {
    if (result.outcome === 'cancelled') return limited ? PUBLISH_TIMED_OUT : null;
    return result.outcome === 'failed' && result.diagnostic.includes('GIT_PUBLISH_CREDENTIALS_REQUIRED') ? PUBLISH_BLOCKED : null;
}
