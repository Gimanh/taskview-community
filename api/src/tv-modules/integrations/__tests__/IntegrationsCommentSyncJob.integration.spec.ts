import axios, { type AxiosInstance } from 'axios';
import { generateKeyPairSync } from 'crypto';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { encrypt } from '../../../utils/crypto';
import { GoalPermissions } from '../../../types/auth.types';
import { forgetGitHubAppInstallationTokens } from '../providers/github-app.provider';
import {
    CommentSpecFixtures,
    PROVIDER_API,
    apiComment,
    captureBroadcasts,
    commentApiPath,
    commentsOfTask,
    insertImportedComment,
    insertIntegration,
    integrationColumns,
    issueCommentsPath,
    linkIssue,
    listPageQuery,
    mappingColumns,
    nockListing,
    runSyncJob,
    setColumns,
    spyOutboundEnqueue,
    spySyncJobEnqueue,
    syncJobEnqueueCalls,
    type CommentProviderName,
    type SpecAuth,
} from './support';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1867;
const api: AxiosInstance = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true, httpAgent: new http.Agent({ keepAlive: false }), timeout: 10000 });
const stamp = Date.now();
const { INTEGRATIONS_CAN_VIEW, COMPONENT_CAN_WATCH_CONTENT } = GoalPermissions;
const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const ITEM_KEYS = ['authType', 'commentEvents', 'commentSettings', 'commentSync', 'createdAt', 'id', 'isActive', 'projectId', 'provider', 'repoExternalId', 'repoFullName', 'repoVisibility', 'updatedAt'];
const COMMENT_SYNC_KEYS = ['deleted', 'finishedAt', 'imported', 'issuesDone', 'issuesTotal', 'reason', 'startedAt', 'state', 'updated'];
const SYNC_RESPONSE_KEYS = ['comments', 'reason', 'status', 'synced', 'tasksCreated'];

type ProviderCase = { key: 'gh' | 'app' | 'gl' | 'gt'; provider: CommentProviderName };
type Linked = { integrationId: number; repo: string; projectId: string; installationId?: string; taskIds: number[] };
type LinkedArgs = { c?: ProviderCase; issues?: number; values?: Record<string, unknown> };
type Item = { id: number; commentEvents: string | null; repoVisibility: string | null; commentSync: Record<string, unknown>; commentSettings: Record<string, unknown> };

const CASES: ProviderCase[] = [
    { key: 'gh', provider: 'github' },
    { key: 'app', provider: 'github' },
    { key: 'gl', provider: 'gitlab' },
    { key: 'gt', provider: 'gitea' },
];
const GH = CASES[0];

const fx = new CommentSpecFixtures({ api, label: 'cjob' });
let server: http.Server;
let goalId = 0;
let jobEnqueue: Awaited<ReturnType<typeof spySyncJobEnqueue>>;
let seq = 0;

async function linked(args: LinkedArgs = {}): Promise<Linked> {
    const c = args.c ?? GH;
    const n = ++seq;
    const repo = `cjob-${c.key}/repo-${stamp}-${n}`;
    const projectId = String(400_000_000 + n);
    let integrationId: number;
    let installationId: string | undefined;
    if (c.key === 'app') {
        installationId = `7${stamp % 1_000_000}${n}`;
        integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: repo, repoExternalId: `5${stamp % 1_000_000}${n}`, authType: 'github_app', installationId });
    } else {
        integrationId = await insertIntegration({ provider: c.provider, projectId: goalId, repoFullName: repo, repoExternalId: c.provider === 'gitlab' ? projectId : null, accessToken: 'tok' });
    }
    await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comment_events: 'subscribed', ...(args.values ?? {}) } });
    const taskIds: number[] = [];
    for (let i = 1; i <= (args.issues ?? 3); i++) taskIds.push(await linkIssue({ integrationId, goalId, issueNumber: i }));
    return { integrationId, repo, projectId, installationId, taskIds };
}

function nockIssuePart(l: Linked, c: ProviderCase = GH, visibility: Record<string, unknown> = { private: false }) {
    if (c.provider === 'gitlab') {
        nock(PROVIDER_API.gitlab).get(`/projects/${l.projectId}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.gitlab).get(`/projects/${l.projectId}`).optionally().reply(200, { visibility: 'private' });
        return;
    }
    nock(PROVIDER_API[c.provider]).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
    nock(PROVIDER_API[c.provider]).get(`/repos/${l.repo}`).optionally().reply(200, visibility);
    if (c.key === 'app') nock(PROVIDER_API.github).get(`/app/installations/${l.installationId}`).optionally().reply(200, { events: ['issues', 'issue_comment'] });
}

const sync = (integrationId: number | unknown, auth: SpecAuth = fx.owner) => api.post('/module/integrations/sync', { integrationId }, auth);
const items = async () => (await api.get(`/module/integrations?projectId=${goalId}`, fx.owner)).data.response as Item[];
const itemOf = async (id: number) => (await items()).find((item) => item.id === id)!;
const gh = (id: number) => apiComment({ provider: 'github', id, body: `b${id}` });
const listingOf = (l: Linked, issueNumber: number, list: unknown[], c: ProviderCase = GH) =>
    nockListing({ provider: c.provider, repo: l.repo, projectId: l.projectId, issueNumber, pages: [list] });
const startAfterOfLast = () => syncJobEnqueueCalls(jobEnqueue).at(-1)?.startAfter;
const startedIso = async (integrationId: number) =>
    (await Database.getInstance().query<{ v: string }>(`SELECT to_char(comments_sync_started_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS v FROM tasks.integrations WHERE id = $1`, [integrationId])).rows[0].v;

const resumeNow = (integrationId: number) =>
    setColumns({ table: 'tasks.integrations', id: integrationId, secondsAgo: { comments_sync_heartbeat_at: 1 } });

async function startRun(l: Linked): Promise<string> {
    nockIssuePart(l);
    const response = await sync(l.integrationId);
    expect(response.data.response.comments).toBe('started');
    return syncJobEnqueueCalls(jobEnqueue).at(-1)!.runStartedAt;
}

describe('Manual repository Sync and the comment job', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        Object.assign(process.env, {
            GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
            GITHUB_APP_CLIENT_SECRET: 'app-secret',
            GITHUB_APP_SLUG: 'taskview-test',
            GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
            GITHUB_APP_WEBHOOK_SECRET: 'cjob-app-secret',
            GITHUB_APP_CALLBACK_URL: `http://localhost:${port}/module/integrations/oauth/github/callback`,
        });
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        captureBroadcasts();
        await spyOutboundEnqueue();
        jobEnqueue = await spySyncJobEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('cjob');
    }, 60000);

    beforeEach(() => {
        jobEnqueue.mockClear();
        forgetGitHubAppInstallationTokens();
        nock(PROVIDER_API.github).post(/\/app\/installations\/\d+\/access_tokens/).optionally().reply(201, { token: 'ghs-job', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    });

    afterEach(() => {
        vi.useRealTimers();
        const pending = nock.pendingMocks();
        nock.cleanAll();
        expect(pending).toEqual([]);
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe.each(CASES)('I2 on $key', (c) => {
        it(`T-230.${c.key} syncs the issues, starts the comment job and lists no comments during the request`, async () => {
            const l = await linked({ c });
            nockIssuePart(l, c);
            const response = await sync(l.integrationId);
            expect(response.status).toBe(200);
            expect(Object.keys(response.data.response).sort()).toEqual(SYNC_RESPONSE_KEYS);
            expect(response.data.response).toMatchObject({ status: 'done', reason: null, comments: 'started', synced: 0, tasksCreated: 0 });

            const row = await integrationColumns(l.integrationId);
            expect(row).toMatchObject({ comments_sync_state: 'running', comments_sync_cursor: null });
            expect(row.comments_sync_started_at).not.toBeNull();
            expect(row.comments_sync_result).toEqual({ issuesDone: 0, issuesTotal: 3, imported: 0, updated: 0, deleted: 0, skippedIssues: 0, reason: null });
            expect(syncJobEnqueueCalls(jobEnqueue)).toEqual([expect.objectContaining({ integrationId: l.integrationId, runStartedAt: await startedIso(l.integrationId) })]);
        });
    });

    it('T-231/T-232 walks every linked issue, sums the counts and finishes', async () => {
        const l = await linked();
        await insertImportedComment({ taskId: l.taskIds[1], provider: 'github', providerCommentId: '29' });
        const runStartedAt = await startRun(l);
        listingOf(l, 1, [gh(11), gh(12)]);
        listingOf(l, 2, [gh(21)]);
        listingOf(l, 3, []);
        nock(PROVIDER_API.github).get(commentApiPath({ provider: 'github', repo: l.repo, issueNumber: 2, commentId: 29 })).reply(404);

        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row).toMatchObject({ comments_sync_state: 'done', comments_sync_cursor: 3 });
        expect(row.comments_sync_finished_at).not.toBeNull();
        for (const taskId of l.taskIds) expect((await mappingColumns(taskId)).comments_synced_at).not.toBeNull();
        expect((await commentsOfTask(l.taskIds[1])).find((r) => r.provider_comment_id === '29')?.deleted_at).not.toBeNull();

        const item = await itemOf(l.integrationId);
        expect(Object.keys(item.commentSync).sort()).toEqual(COMMENT_SYNC_KEYS);
        expect(item.commentSync).toMatchObject({ state: 'done', issuesDone: 3, issuesTotal: 3, imported: 3, updated: 0, deleted: 1, reason: null });
        expect(item.commentSync.startedAt).not.toBeNull();
        expect(item.commentSync.finishedAt).not.toBeNull();
    });

    it('T-233 starts nothing new on a second press while the job runs, and runs parallel presses once', async () => {
        const l = await linked();
        await startRun(l);
        nockIssuePart(l);
        const second = await sync(l.integrationId);
        expect(second.data.response.comments).toBe('already_running');
        expect(jobEnqueue).toHaveBeenCalledTimes(1);

        const other = await linked();
        nock(PROVIDER_API.github).get(`/repos/${other.repo}/issues`).query(true).delay(300).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${other.repo}`).optionally().reply(200, { private: false });
        const [a, b] = await Promise.all([sync(other.integrationId), sync(other.integrationId)]);
        expect([a.data.response.status, b.data.response.status].sort()).toEqual(['done', 'in_progress']);
        const lease = await Database.getInstance().query<{ free: boolean }>('SELECT (sync_locked_until IS NULL OR sync_locked_until < now()) AS free FROM tasks.integrations WHERE id = $1', [other.integrationId]);
        expect(lease.rows[0].free).toBe(true);
    });

    it('T-234 shows a run with a stale heartbeat as interrupted, restarts it and drops the old job', async () => {
        const l = await linked();
        const oldRun = await startRun(l);
        await setColumns({ table: 'tasks.integrations', id: l.integrationId, secondsAgo: { comments_sync_heartbeat_at: 11 * 60 } });
        expect((await itemOf(l.integrationId)).commentSync).toMatchObject({ state: 'failed', reason: 'interrupted' });

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, secondsAgo: { comments_sync_started_at: 11 * 60 + 5 } });
        const restarted = await startRun(l);
        expect(restarted).not.toBe(oldRun);

        const before = await integrationColumns(l.integrationId);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt: oldRun });
        expect(await integrationColumns(l.integrationId)).toEqual(before);
    });

    it('T-235 resumes from the cursor after running out of wall time', async () => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        listingOf(l, 1, [gh(31)]);
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 2 })).query(listPageQuery('github', 1)!)
            .reply(() => {
                vi.setSystemTime(Date.now() + 4 * 60_000 + 1000);
                return [200, [gh(32)]];
            });
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        vi.useRealTimers();
        const paused = await integrationColumns(l.integrationId);
        expect(paused).toMatchObject({ comments_sync_state: 'running', comments_sync_cursor: 2 });
        expect(paused.comments_sync_result).toMatchObject({ issuesDone: 2 });
        expect(startAfterOfLast()).toBe(5);

        listingOf(l, 3, [gh(33)]);
        await resumeNow(l.integrationId);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        expect((await integrationColumns(l.integrationId)).comments_sync_state).toBe('done');
        const all = await Promise.all(l.taskIds.map((taskId) => commentsOfTask(taskId)));
        expect(all.map((rows) => rows.length)).toEqual([1, 1, 1]);
    });

    it('T-236 re-sends itself after 300 provider requests', async () => {
        const l = await linked({ issues: 5 });
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        const { IntegrationsIssueReconciler } = await import('../IntegrationsIssueReconciler');
        const spy = vi.spyOn(IntegrationsIssueReconciler.prototype, 'reconcile').mockResolvedValue({
            status: 'done', reason: null, imported: 0, updated: 0, deleted: 0, requests: 100,
        } as never);
        let calls = 0;
        try {
            await runSyncJob({ integrationId: l.integrationId, runStartedAt });
            calls = spy.mock.calls.length;
        } finally {
            spy.mockRestore();
        }
        expect(calls).toBe(3);
        expect((await integrationColumns(l.integrationId)).comments_sync_cursor).toBe(3);
        expect(jobEnqueue).toHaveBeenCalledTimes(1);
        expect(syncJobEnqueueCalls(jobEnqueue)[0]).toMatchObject({ integrationId: l.integrationId, runStartedAt });
    });

    it('T-237 lists per issue only, and Gitea in one request without a query', async () => {
        const c = CASES[3];
        const l = await linked({ c, issues: 2 });
        nockIssuePart(l, c);
        await sync(l.integrationId);
        const runStartedAt = syncJobEnqueueCalls(jobEnqueue).at(-1)!.runStartedAt;
        const repoWide = nock(PROVIDER_API.gitea).get(`/repos/${l.repo}/issues/comments`).query(true).reply(200, []);
        listingOf(l, 1, [apiComment({ provider: 'gitea', id: 1, body: 'x' })], c);
        listingOf(l, 2, [], c);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        expect(repoWide.isDone()).toBe(false);
        nock.cleanAll();
    });

    it('T-238 waits for the rate limit reset, caps the wait at an hour and gives up after six hours', async () => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        const limited = (resetIn: number) =>
            nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 2 })).query(listPageQuery('github', 1)!)
                .reply(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + resetIn) });

        listingOf(l, 1, []);
        limited(120);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        expect(await integrationColumns(l.integrationId)).toMatchObject({ comments_sync_state: 'running', comments_sync_cursor: 1 });
        expect(startAfterOfLast()).toBeGreaterThanOrEqual(115);
        expect(startAfterOfLast()).toBeLessThanOrEqual(125);

        limited(7200);
        await resumeNow(l.integrationId);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        expect(startAfterOfLast()).toBe(3600);

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, secondsAgo: { comments_sync_started_at: 6 * 3600 + 60 } });
        const shifted = await startedIso(l.integrationId);
        limited(120);
        await resumeNow(l.integrationId);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt: shifted });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('partial');
        expect(row.comments_sync_result).toMatchObject({ reason: 'rate_limited' });
        expect(row.comments_sync_finished_at).not.toBeNull();
    });

    it.each([[401, {}], [403, {}]])('T-239 fails with no access on %i without a rate limit signal', async (status, headers) => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!)
            .times(status === 401 ? 2 : 1).reply(status, { message: 'no' }, headers);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('failed');
        expect(row.comments_sync_result).toMatchObject({ reason: 'no_access' });
        expect(row.comments_sync_finished_at).not.toBeNull();
        expect(jobEnqueue).not.toHaveBeenCalled();
    });

    it('T-235 B11 keeps a paused run showing as running and lets no second job of the run walk before the resume time', async () => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        listingOf(l, 1, []);
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 2 })).query(listPageQuery('github', 1)!)
            .reply(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 900) });
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const paused = await integrationColumns(l.integrationId);
        expect(paused.comments_sync_heartbeat_at!.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
        await setColumns({ table: 'tasks.integrations', id: l.integrationId, secondsAgo: { comments_sync_started_at: 30 * 60 } });
        expect((await itemOf(l.integrationId)).commentSync).toMatchObject({ state: 'running' });

        const shifted = await startedIso(l.integrationId);
        const before = await integrationColumns(l.integrationId);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt: shifted });
        expect(await integrationColumns(l.integrationId)).toEqual(before);
        expect(jobEnqueue).toHaveBeenCalledTimes(1);
    });

    it('T-235 B13 lets only one of two parallel jobs of the same run walk', async () => {
        const l = await linked({ issues: 2 });
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        listingOf(l, 1, []);
        listingOf(l, 2, []);
        await Promise.all([runSyncJob({ integrationId: l.integrationId, runStartedAt }), runSyncJob({ integrationId: l.integrationId, runStartedAt })]);
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('done');
        expect(row.comments_sync_result).toMatchObject({ issuesDone: 2, issuesTotal: 2 });
    });

    it.each([404, 410])('T-239 B5 skips an issue that answers %i and walks the rest', async (status) => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        listingOf(l, 1, [gh(51)]);
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 2 })).query(listPageQuery('github', 1)!).reply(status, { message: 'Not Found' });
        listingOf(l, 3, [gh(53)]);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('partial');
        expect(row.comments_sync_result).toMatchObject({ issuesDone: 3, skippedIssues: 1, imported: 2 });
        expect((await commentsOfTask(l.taskIds[0])).length).toBe(1);
        expect((await commentsOfTask(l.taskIds[2])).length).toBe(1);
        expect(jobEnqueue).not.toHaveBeenCalled();
    });

    it('T-239 B7 renews a refused token once and finishes the run with the new one', async () => {
        const l = await linked({ issues: 2 });
        const runStartedAt = await startRun(l);
        jobEnqueue.mockClear();
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!).reply(401, { message: 'Bad credentials' });
        listingOf(l, 1, [gh(61)]);
        listingOf(l, 2, [gh(62)]);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('done');
        expect(row.comments_sync_result).toMatchObject({ issuesDone: 2, imported: 2, skippedIssues: 0 });
    });

    it('T-240 finishes partial when an issue hits the per-task cap', async () => {
        const l = await linked({ issues: 1 });
        await Database.getInstance().query(
            `INSERT INTO tv_comments.comments (task_id, body, origin, provider, provider_comment_id, external_login)
             SELECT $1, '<p>seed</p>', 'provider', 'github', (10000000 + g)::text, 'seed' FROM generate_series(1, 2000) AS g`,
            [l.taskIds[0]],
        );
        const runStartedAt = await startRun(l);
        const { IntegrationsIssueReconciler } = await import('../IntegrationsIssueReconciler');
        const spy = vi.spyOn(IntegrationsIssueReconciler.prototype, 'reconcile').mockResolvedValue({
            status: 'partial', reason: 'too_many_comments', imported: 0, updated: 0, deleted: 0, requests: 21,
        } as never);
        try {
            await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        } finally {
            spy.mockRestore();
        }
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('partial');
        expect(row.comments_sync_result).toMatchObject({ skippedIssues: 1, reason: 'too_many_comments' });
    });

    it('T-241 stops after the next ten-issue check once the integration is turned off', async () => {
        const l = await linked({ issues: 12 });
        const runStartedAt = await startRun(l);
        for (let issue = 1; issue <= 10; issue++) {
            if (issue === 3) {
                nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 3 })).query(listPageQuery('github', 1)!)
                    .reply(async () => {
                        await Database.getInstance().query('UPDATE tasks.integrations SET is_active = false WHERE id = $1', [l.integrationId]);
                        return [200, []];
                    });
            } else {
                listingOf(l, issue, []);
            }
        }
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('failed');
        expect(row.comments_sync_result).toMatchObject({ reason: 'interrupted' });
    }, 15000);

    it('T-241 drops a run that starts while the integration is off', async () => {
        const l = await linked();
        const runStartedAt = await startRun(l);
        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { is_active: false } });
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('failed');
        expect(row.comments_sync_result).toMatchObject({ reason: 'interrupted' });
    });

    it('T-242 skips an issue whose reconcile is already running and stamps the others inside the throttle window', async () => {
        const l = await linked({ issues: 2 });
        await setColumns({ table: 'tasks.integration_task_map', id: l.taskIds[0], secondsAgo: { comments_sync_lease_until: -60 } });
        await setColumns({ table: 'tasks.integration_task_map', id: l.taskIds[1], secondsAgo: { comments_synced_at: 30 } });
        const before = (await mappingColumns(l.taskIds[1])).comments_synced_at;
        const runStartedAt = await startRun(l);
        listingOf(l, 2, []);
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        const row = await integrationColumns(l.integrationId);
        expect(row.comments_sync_state).toBe('done');
        expect(row.comments_sync_result).toMatchObject({ issuesDone: 2 });
        expect((await mappingColumns(l.taskIds[1])).comments_synced_at).not.toEqual(before);
    });

    it('T-243/AC-24 refuses a turned-off integration and one without a repository, and reports a failing issue part', async () => {
        const off = await linked({ values: { is_active: false } });
        const refused = await sync(off.integrationId);
        expect(refused.status).toBe(409);
        expect(refused.data).toBe('The integration is turned off');

        const bare = await insertIntegration({ provider: 'github', projectId: goalId, accessToken: 'tok' });
        const noRepo = await sync(bare);
        expect(noRepo.status).toBe(409);
        expect(noRepo.data).toBe('No repository is selected for this integration');

        const broken = await linked();
        nock(PROVIDER_API.github).get(`/repos/${broken.repo}/issues`).query(true).reply(502);
        nock(PROVIDER_API.github).get(`/repos/${broken.repo}`).optionally().reply(200, { private: false });
        expect((await sync(broken.integrationId)).data.response).toEqual({ synced: 0, status: 'failed', reason: 'provider_error', tasksCreated: 0, comments: 'not_started' });

        const denied = await linked();
        nock(PROVIDER_API.github).get(`/repos/${denied.repo}/issues`).query(true).reply(401);
        nock(PROVIDER_API.github).get(`/repos/${denied.repo}`).optionally().reply(401);
        expect((await sync(denied.integrationId)).data.response).toMatchObject({ status: 'failed', reason: 'no_access', comments: 'not_started' });
        expect(jobEnqueue).not.toHaveBeenCalled();
    });

    it('T-244 refuses members and tokens without the manage permission, before the turned-off check', async () => {
        const l = await linked({ values: { is_active: false } });
        const viewer = await fx.addMember({ label: 'viewer', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, INTEGRATIONS_CAN_VIEW] });
        expect((await sync(l.integrationId, viewer.auth)).status).toBe(403);
        const token = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT, INTEGRATIONS_CAN_VIEW] });
        expect((await sync(l.integrationId, token)).status).toBe(403);
        const stranger = await fx.createUser({ label: 'stranger' });
        const foreign = await sync(l.integrationId, stranger.auth);
        expect(foreign.status).toBeGreaterThanOrEqual(400);
        expect(foreign.status).toBeLessThan(500);
        expect(foreign.status).not.toBe(409);
    });

    it.each([['nothing', undefined], ['a string', 'abc'], ['a negative', -1], ['zero', 0], ['a fraction', 1.5], ['null', null], ['beyond int4', 2147483648], ['an array', [1]], ['an object', {}]])(
        'T-245 answers 4xx for %s as integrationId',
        async (_name, value) => {
            const response = value === undefined ? await api.post('/module/integrations/sync', {}, fx.owner) : await sync(value);
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
        },
    );

    it('T-246 upgrades an OAuth hook on the press, retries after a failure and skips a subscribed one', async () => {
        const l = await linked({ values: { comment_events: null, webhook_id: '77' } });
        await Database.getInstance().query('UPDATE tasks.integrations SET webhook_secret_encrypted = $1 WHERE id = $2', [encrypt('hook-secret'), l.integrationId]);
        nockIssuePart(l);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/hooks/77`).reply(200, { id: 77, events: ['issues'], config: { url: 'https://api.test/x', content_type: 'json' } })
            .patch(`/repos/${l.repo}/hooks/77`).reply(403);
        await sync(l.integrationId);
        expect((await integrationColumns(l.integrationId)).comment_events).toBe('failed');

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_sync_state: 'done' } });
        nockIssuePart(l);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/hooks/77`).reply(200, { id: 77, events: ['issues'], config: { url: 'https://api.test/x', content_type: 'json' } })
            .patch(`/repos/${l.repo}/hooks/77`).reply(200, { id: 77 });
        await sync(l.integrationId);
        expect((await integrationColumns(l.integrationId)).comment_events).toBe('subscribed');

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_sync_state: 'done' } });
        nockIssuePart(l);
        await sync(l.integrationId);
    });

    it('T-246 reads the App events and caches them for ten minutes', async () => {
        const app = CASES[1];
        const l = await linked({ c: app, values: { comment_events: null } });
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}`).optionally().reply(200, { private: true });
        nock(PROVIDER_API.github).get(`/app/installations/${l.installationId}`).matchHeader('authorization', /^Bearer ey/).reply(200, { events: ['issues'] });
        await sync(l.integrationId);
        expect((await integrationColumns(l.integrationId)).comment_events).toBe('missing');

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_sync_state: 'done' } });
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}`).optionally().reply(200, { private: true });
        await sync(l.integrationId);
    });

    it('T-247 refreshes the visibility and keeps the old value when the check fails', async () => {
        const l = await linked();
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}`).reply(200, { private: true });
        await sync(l.integrationId);
        expect((await integrationColumns(l.integrationId)).repo_visibility).toBe('private');

        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_sync_state: 'done' } });
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}`).reply(500);
        const response = await sync(l.integrationId);
        expect(response.data.response.status).toBe('done');
        expect((await integrationColumns(l.integrationId)).repo_visibility).toBe('private');
    });

    it('T-248 lists items with exactly the public keys and nothing of the job internals', async () => {
        const l = await linked({ issues: 0 });
        const item = await itemOf(l.integrationId);
        expect(Object.keys(item).sort()).toEqual(ITEM_KEYS);
        expect(Object.keys(item.commentSettings).sort()).toEqual(['composerDefaultOn', 'sendComments']);
        expect(Object.keys(item.commentSync).sort()).toEqual(COMMENT_SYNC_KEYS);
        expect(item.commentSync).toEqual({ state: null, startedAt: null, finishedAt: null, issuesDone: 0, issuesTotal: 0, imported: 0, updated: 0, deleted: 0, reason: null });
        const json = JSON.stringify(await items());
        for (const word of ['cursor', 'heartbeat', 'locked', 'lease', 'token', 'secret']) expect(json).not.toContain(word);

        const outsiderMember = await fx.addMember({ label: 'noint', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT] });
        expect((await api.get(`/module/integrations?projectId=${goalId}`, outsiderMember.auth)).status).toBe(403);
    });

    it('T-249 keeps automatic syncs to issues only', async () => {
        const l = await linked();
        await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { is_active: false } });
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).optionally().reply(200, []);
        const toggled = await api.patch('/module/integrations/toggle', { id: l.integrationId, isActive: true }, fx.owner);
        expect(toggled.status).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(jobEnqueue).not.toHaveBeenCalled();
        expect((await integrationColumns(l.integrationId)).comments_sync_state).toBeNull();
    });

    it('T-250 shows progress while the job runs', async () => {
        const l = await linked({ issues: 2 });
        const runStartedAt = await startRun(l);
        let seen: Record<string, unknown> | null = null;
        listingOf(l, 1, []);
        nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 2 })).query(listPageQuery('github', 1)!)
            .reply(async () => {
                seen = (await itemOf(l.integrationId)).commentSync;
                return [200, []];
            });
        await runSyncJob({ integrationId: l.integrationId, runStartedAt });
        expect(seen).toMatchObject({ state: 'running', issuesDone: 1 });
    });
});
