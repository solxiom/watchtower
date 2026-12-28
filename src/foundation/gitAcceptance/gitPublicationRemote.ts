/**
 * Where an accepted commit is published. A lane binding names a branch but no
 * remote, so the remote is the one the checkout's own branch tracks. Nothing is
 * guessed: a branch without an upstream of the same name has no publication
 * target (`GIT_REMOTE_UNKNOWN`). Both reads are local; neither contacts a remote.
 */
import gitDriver from '@nirvana/base/git';
import {nodePackGitInspector} from '../pack/index.js';

/** The remote grammar the packaged `git.push` task accepts. */
const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const UPSTREAM = '--format=%(upstream:remotename) %(upstream:remoteref)';

export async function upstreamRemote(repoPath: string, branch: string): Promise<string | null> {
    const ref = `refs/heads/${branch}`;
    const [remote, remoteRef] = (await upstreamOf(repoPath, ref)).split(' ');
    return REMOTE.test(remote) && remoteRef === ref ? remote : null;
}

/** Whether the last known state of the remote branch already contains `sha`, whoever pushed it. */
export async function remoteTracksCommit(repoPath: string, remote: string, branch: string, sha: string): Promise<boolean> {
    const contained = await nodePackGitInspector.isAncestor(repoPath, sha, `refs/remotes/${remote}/${branch}`);
    return contained.ok && contained.value;
}

/**
 * NIRVANA_API_GAP: `gitDriver.raw({repoPath, args: ['config', …]})` drops
 * `repoPath` and reads the process's own repository, and `gitDriver.config`
 * builds a shell string. `for-each-ref` answers the same question through neither.
 */
async function upstreamOf(repoPath: string, ref: string): Promise<string> {
    try {
        return String(await gitDriver.raw({repoPath, args: ['for-each-ref', UPSTREAM, ref]})).trim();
    } catch {
        return '';
    }
}
