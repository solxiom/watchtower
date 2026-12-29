/**
 * The closed command lines the lane observer may start, one table for a single
 * question and one for an attachable conversation.
 *
 * A caller selects an adapter, a model, an effort, and text; it cannot supply an
 * executable, a flag, or an environment. No observer may change anything:
 * `claude` runs without tools, `codex` in its read-only sandbox without
 * approvals, and `opencode` with every permission denied on a private server.
 */
import type {WatchObserverModelProfile} from '../../../contracts/watchObserver.js';

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;

export function isObserverModel(model: string): boolean {
    return MODEL.test(model);
}

/** One question; the evidence arrives on stdin and the answer leaves on stdout. */
export function observerQuestionCommand(profile: WatchObserverModelProfile, instruction: string): readonly string[] {
    const {adapter, model, effort} = profile;
    switch (adapter) {
        case 'claude': return ['claude', '-p', '--model', model, '--effort', effort, '--tools', '', '--safe-mode',
            '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text', '--system-prompt', instruction];
        case 'codex-cli': return ['codex', 'exec', '-m', model, '-c', `model_reasoning_effort="${effort}"`, '--sandbox', 'read-only',
            '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--color', 'never', instruction];
        case 'opencode-cli': return [...openCode(profile), 'run', '--standalone', '--archived', '-m', `${model}#${effort}`, instruction];
    }
}

/** An interactive conversation that starts with the lane state. */
export function observerConversationCommand(
    profile: WatchObserverModelProfile, instruction: string, state: string
): readonly string[] {
    const {adapter, model, effort} = profile;
    switch (adapter) {
        case 'claude': return ['claude', '--model', model, '--effort', effort, '--tools', '', '--safe-mode',
            '--strict-mcp-config', '--system-prompt', instruction, state];
        case 'codex-cli': return ['codex', '-m', model, '-c', `model_reasoning_effort="${effort}"`, '--sandbox', 'read-only',
            '--ask-for-approval', 'never', `${instruction}\n\n${state}`];
        case 'opencode-cli': return [...openCode(profile), '--standalone', '--prompt', `${instruction}\n\n${state}`];
    }
}

/** The interactive OpenCode client takes its model only from configuration. */
function openCode({model, effort}: WatchObserverModelProfile): readonly string[] {
    const config = JSON.stringify({model: `${model}#${effort}`, permission: {'*': 'deny'}});
    return ['env', `OPENCODE_CONFIG_CONTENT=${config}`, 'opencode'];
}
