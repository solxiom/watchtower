/** Applying a reviewer `accept` against real Git, real journals, and the real CA-12 adapter. */
import {appendFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {settlesAccept, type WatchAcceptReport} from '../../../src/foundation/task/watch/accept/watchAcceptContracts.js';
import {verifiedAcceptedTargets} from '../../../src/foundation/task/watch/watchJournalReaders.js';
import {AcceptLane, VERIFIED_PUSH, VERIFIED_RECORD, type AppendedEvent} from './support/watchAcceptFixture.js';

describe('WatchAcceptApplier', () => {
    let lane: AcceptLane;
    beforeEach(() => { lane = new AcceptLane(); });
    afterEach(() => { lane.remove(); });

    const accept = (event: AppendedEvent): Promise<WatchAcceptReport> => lane.apply(lane.append(event));

    async function refuses(event: AppendedEvent, reason: string): Promise<void> {
        const report = await accept(event);
        expect([report.status, report.reason]).withContext(report.detail ?? '').toEqual(['refused', reason]);
        expect(settlesAccept(report)).toBeFalse();
        expect(lane.journal()).toEqual([]);
        expect(lane.runner.invocations).toEqual([]);
    }

    describe('acceptance', () => {
        it('records a verified acceptance and pushes the commit from its own checkout', async () => {
            const sha = lane.change('src/one.ts');
            const report = await accept({commits: {repo: sha}});

            expect([report.status, report.reason]).withContext(report.detail ?? '').toEqual(['accepted', null]);
            expect(lane.journal()).toEqual([...VERIFIED_RECORD, ...VERIFIED_PUSH]);
            expect([...verifiedAcceptedTargets(lane.laneDir)]).toEqual(['B1']);
            expect(lane.remoteHead()).toBe(sha);
            expect(lane.runner.invocations[1].context.workspace).toBe(lane.lane.repo);
        });

        it('replays the same accept without a second effect', async () => {
            const candidate = lane.append({commits: {repo: lane.change('src/one.ts')}});
            await lane.apply(candidate);
            const before = lane.journal();

            expect((await lane.apply(candidate)).status).toBe('accepted');
            expect(lane.journal()).toEqual(before);
            expect(lane.runner.invocations.length).toBe(2);
        });

        it('publishes the next batch in a repository that was already published once', async () => {
            await accept({commits: {repo: lane.change('src/one.ts')}});
            const second = lane.change('lib/two.ts');
            const report = await accept({batch: 'B2', session: 'review-2', commits: {repo: second}});

            expect(report.status).withContext(report.detail ?? '').toBe('accepted');
            expect(lane.remoteHead()).toBe(second);
            expect(lane.runner.count('git.publish-commits')).toBe(2);
            expect([...verifiedAcceptedTargets(lane.laneDir)].sort()).toEqual(['B1', 'B2']);
        });

        it('settles an accept that a later reviewer verdict replaced', async () => {
            const first = lane.append({commits: {repo: 'bad'}});
            lane.append({type: 'reject'});
            const report = await lane.apply(first);
            expect([report.status, settlesAccept(report)]).toEqual(['superseded', true]);
            expect(lane.journal()).toEqual([]);
        });

        it('retries a record task that failed, then stops after three attempts', async () => {
            const candidate = lane.append({commits: {repo: lane.change('src/one.ts')}});
            lane.runner.recordFails = true;
            for (let attempt = 0; attempt < 3; attempt += 1) expect((await lane.apply(candidate)).status).toBe('refused');
            expect((await lane.apply(candidate)).reason).toBe('WATCH_ACCEPT_ATTEMPTS_EXHAUSTED');
            expect(lane.runner.invocations.length).toBe(3);
            expect(verifiedAcceptedTargets(lane.laneDir).size).toBe(0);

            lane.runner.recordFails = false;
            const fresh = await accept({commits: {repo: lane.lane.git('rev-parse', 'HEAD').trim()}});
            expect(fresh.status).withContext(fresh.detail ?? '').toBe('accepted');
        });
    });

    describe('refusals before the journal', () => {
        it('refuses a commits value that is not a map of full hashes', async () => {
            await refuses({commits: {repo: 'abc123'}}, 'WATCH_ACCEPT_COMMITS_INVALID');
            await refuses({commits: {repo: 7}}, 'WATCH_ACCEPT_COMMITS_INVALID');
        });

        it('refuses the session that implemented the batch', async () => {
            const commits = {repo: lane.change('src/one.ts')};
            lane.append({type: 'handoff', role: 'implementer', session: 'worker-1'});
            await refuses({session: 'worker-1', commits}, 'GIT_OWNERSHIP_MISMATCH');
            await refuses({session: 'msp-batch-B1', commits}, 'GIT_OWNERSHIP_MISMATCH');
        });

        it('refuses a batch the pack does not have', async () => {
            await refuses({batch: 'B9', commits: {repo: lane.change('src/one.ts')}}, 'WATCH_ACCEPT_BATCH_UNKNOWN');
        });

        it('refuses a coordinator-journal accept and one the journal does not hold', async () => {
            const candidate = lane.append({commits: {repo: lane.change('src/one.ts')}});
            for (const forged of [{...candidate, stream: 'coordinator' as const}, {...candidate, eventId: 'other'}, {...candidate, sequence: 4}]) {
                expect((await lane.apply(forged)).reason).toBe('WATCH_ACCEPT_EVENT_UNRESOLVED');
            }
            expect(lane.journal()).toEqual([]);
        });

        it('refuses while the worker journal ends in a partial record', async () => {
            const candidate = lane.append({commits: {repo: lane.change('src/one.ts')}});
            appendFileSync(join(lane.laneDir, 'state', 'worker-events.jsonl'), '{"schemaVersion":1');
            expect((await lane.apply(candidate)).status).toBe('refused');
            expect(lane.journal()).toEqual([]);
        });
    });

    describe('commit set', () => {
        it('refuses a commit that does not exist, is off the branch, or names an unbound repository', async () => {
            await refuses({commits: {repo: 'a'.repeat(40)}}, 'GIT_COMMIT_NOT_FOUND');
            await refuses({commits: {elsewhere: 'a'.repeat(40)}}, 'GIT_REPOSITORY_NOT_BOUND');
            lane.lane.git('checkout', '-q', '-b', 'side');
            const side = lane.change('src/side.ts');
            lane.lane.git('checkout', '-q', 'main');
            await refuses({commits: {repo: side}}, 'GIT_ANCESTRY_INVALID');
        });

        it('refuses an accept that omits a repository the batch changed', async () => {
            await refuses({}, 'GIT_COMMIT_SET_EMPTY');
            lane.addChangedRepository('other');
            await refuses({commits: {repo: lane.change('src/one.ts')}}, 'GIT_COMMIT_SET_INCOMPLETE');
        });

        it('refuses a commit that carries an unaccepted batch, whether it added or changed the file', async () => {
            lane.change('src/one.ts');
            await refuses({commits: {repo: lane.change('lib/two.ts')}}, 'GIT_UNEXPECTED_FILES');
        });

        it('refuses a commit with no change the batch claims', async () => {
            await refuses({commits: {repo: lane.change('notes.md')}}, 'WATCH_ACCEPT_NO_CLAIMED_CHANGE');
        });

        it('tolerates unclaimed paths and deletions beside the batch\'s own change', async () => {
            lane.change('notes.md');
            lane.lane.git('rm', '-q', 'src/app.ts');
            const report = await accept({commits: {repo: lane.change('src/one.ts')}});
            expect(report.status).withContext(report.detail ?? '').toBe('accepted');
        });

        it('refuses a pack manifest whose bytes changed after sealing', async () => {
            const sha = lane.change('src/one.ts');
            lane.lane.write(lane.lane.packFile('implementation-pack.json'), '{}');
            await refuses({commits: {repo: sha}}, 'WATCH_ACCEPT_BASELINE_UNAVAILABLE');
        });
    });

    describe('publication', () => {
        it('holds the event while a push can be retried, and recovers without a second acceptance', async () => {
            const sha = lane.change('src/one.ts');
            const candidate = lane.append({commits: {repo: sha}});
            renameSync(lane.remote, `${lane.remote}.away`);
            const pending = await lane.apply(candidate);
            expect([pending.status, settlesAccept(pending)]).toEqual(['publication-pending', false]);
            expect([...verifiedAcceptedTargets(lane.laneDir)]).toEqual(['B1']);

            renameSync(`${lane.remote}.away`, lane.remote);
            expect((await lane.apply(candidate)).status).toBe('accepted');
            expect(lane.remoteHead()).toBe(sha);
            expect(lane.runner.count('git.record-acceptance')).toBe(1);
        });

        it('hands an unreachable remote over once as a durable publication-partial event', async () => {
            const sha = lane.change('src/one.ts');
            const candidate = lane.append({commits: {repo: sha}});
            renameSync(lane.remote, `${lane.remote}.away`);
            const statuses: string[] = [];
            for (let tick = 0; tick < 4; tick += 1) statuses.push((await lane.apply(candidate)).status);

            expect(statuses).toEqual(['publication-pending', 'publication-pending', 'publication-escalated', 'publication-escalated']);
            expect(lane.runner.count('git.publish-commits')).toBe(3);
            expect(lane.coordinatorEvents()).toEqual([jasmine.objectContaining({
                type: 'publication-partial', sequence: 0, causationId: candidate.eventId, batchId: 'B1',
                payload: {batchId: 'B1', pending: [{repositoryId: 'repo', sha, reason: jasmine.any(String)}]}
            })]);
        });

        it('escalates at once when the branch tracks no remote', async () => {
            lane.lane.git('branch', '--unset-upstream');
            const report = await accept({commits: {repo: lane.change('src/one.ts')}});
            expect([report.status, report.reason]).toEqual(['publication-escalated', 'GIT_REMOTE_UNKNOWN']);
            expect([...verifiedAcceptedTargets(lane.laneDir)]).toEqual(['B1']);
            expect(lane.runner.count('git.publish-commits')).toBe(0);
        });

        it('pushes nothing when the operator already published the commit', async () => {
            const sha = lane.change('src/one.ts');
            lane.lane.git('push', '-q', 'shared', 'main');
            expect((await accept({commits: {repo: sha}})).status).toBe('accepted');
            expect(lane.runner.count('git.publish-commits')).toBe(0);
        });
    });
});
