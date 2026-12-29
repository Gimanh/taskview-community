import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import {
    CommentSpecFixtures,
    PROVIDER_API,
    clearExternalActions,
    countExternalActions,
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
    setColumns,
    spyOutboundEnqueue,
    syncedBroadcasts,
    type CapturedBroadcast,
    type SpecAuth,
    type SpecMember,
    type SpecUser,
} from './support';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1866;
const api: AxiosInstance = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true, httpAgent: new http.Agent({ keepAlive: false }), timeout: 8000 });
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL } = GoalPermissions;
const TOP_KEYS = ['canSync', 'issueUrl', 'provider', 'reconcile', 'sending', 'syncedAt'];
const SENDING_KEYS = ['canPost', 'defaultOn', 'enabled', 'postAs', 'repoPublic'];
const SYNC_KEYS = ['deleted', 'imported', 'reason', 'status', 'syncedAt', 'updated'];

type Wrapped<T> = { response: T };
type ExternalDto = {
    provider: string; issueUrl: string; syncedAt: string | null; canSync: boolean; reconcile: string;
    sending: { enabled: boolean; defaultOn: boolean; repoPublic: boolean; canPost: boolean; postAs: string };
};
type SyncDto = { status: string; reason: string | null; imported: number; updated: number; deleted: number; syncedAt: string };
type Linked = { integrationId: number; taskId: number; repo: string; projectId: string };
type LinkedArgs = { provider?: 'github' | 'gitlab'; values?: Record<string, unknown>; tokenless?: boolean; webhookSecret?: string };

const fx = new CommentSpecFixtures({ api, label: 'tasksync' });
let server: http.Server;
let goalId = 0;
let otherGoalId = 0;
let reader: SpecMember;
let poster: SpecMember;
let writer: SpecMember;
let noView: SpecMember;
let outsider: SpecUser;
let tokNoComment: SpecAuth;
let tokOtherGoal: SpecAuth;
let tokNoPost: SpecAuth;
let tokFull: SpecAuth;
let broadcasts: CapturedBroadcast[];
const unmatched: string[] = [];
let seq = 0;

async function linked(args: LinkedArgs = {}): Promise<Linked> {
    const n = ++seq;
    const provider = args.provider ?? 'github';
    const repo = `tsync/repo-${fx.run}-${n}`;
    const projectId = String(500_000_000 + n);
    const integrationId = await insertIntegration({
        provider, projectId: goalId, repoFullName: repo, repoExternalId: provider === 'gitlab' ? projectId : null, accessToken: args.tokenless ? null : 'tok', webhookSecret: args.webhookSecret,
    });
    await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comment_events: 'subscribed', ...(args.values ?? {}) } });
    const taskId = await linkIssue({ integrationId, goalId, issueNumber: 1 });
    return { integrationId, taskId, repo, projectId };
}

const external = (taskId: number | string, auth: SpecAuth = fx.owner) => api.get<Wrapped<ExternalDto | null>>(`/module/comments/task/${taskId}/external`, auth);
const syncNow = (taskId: number | string, auth: SpecAuth = fx.owner) => api.post<Wrapped<SyncDto>>(`/module/comments/task/${taskId}/external/sync`, {}, auth);
const listing = (l: Linked, items: unknown[], provider: 'github' | 'gitlab' = 'github') =>
    nockListing({ provider, repo: l.repo, projectId: l.projectId, issueNumber: 1, pages: [items] });
const gh = (id: number, extra: Partial<Parameters<typeof apiComment>[0]> = {}) => apiComment({ provider: 'github', id, body: `b${id}`, ...extra });
const bodyOf = <T>(data: unknown): T => ((data as { response?: T }).response ?? data) as T;
const reconcileFinished = async (taskId: number) =>
    vi.waitFor(async () => {
        expect(nock.pendingMocks()).toEqual([]);
        const lease = await Database.getInstance().query<{ free: boolean }>(
            'SELECT (comments_sync_lease_until IS NULL OR comments_sync_lease_until < now()) AS free FROM tasks.integration_task_map WHERE task_id = $1', [taskId],
        );
        expect(lease.rows[0].free).toBe(true);
    }, { timeout: 8000 });

describe('Comments of one task against its issue (C4, C5)', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        nock.emitter.on('no match', (req: { hostname?: string; path?: string }) => {
            if (req.hostname && !/localhost|127\.0\.0\.1/.test(req.hostname)) unmatched.push(`${req.hostname}${req.path ?? ''}`);
        });
        broadcasts = captureBroadcasts();
        await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('tasksync');
        otherGoalId = await fx.createGoal('tasksync-other');
        const base = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW];
        reader = await fx.addMember({ label: 'reader', goalId, permissions: base });
        poster = await fx.addMember({ label: 'poster', goalId, permissions: [...base, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
        writer = await fx.addMember({ label: 'writer', goalId, permissions: [...base, COMMENT_CAN_ADD] });
        noView = await fx.addMember({ label: 'noview', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD] });
        outsider = await fx.createUser({ label: 'outsider' });
        tokNoComment = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT] });
        tokOtherGoal = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD], goalIds: [otherGoalId] });
        tokNoPost = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD] });
        tokFull = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
    }, 60000);

    beforeEach(async () => {
        unmatched.length = 0;
        await clearExternalActions({ userIds: [fx.ownerId], kind: 'sync' });
    });

    afterEach(() => {
        expect(nock.pendingMocks()).toEqual([]);
        expect(unmatched).toEqual([]);
        nock.cleanAll();
        vi.useRealTimers();
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe('C4: opening a linked task', () => {
        it('T-200 describes the link and starts a reconcile', async () => {
            const l = await linked();
            listing(l, []);
            const response = await external(l.taskId);
            expect(response.status).toBe(200);
            const dto = response.data.response!;
            expect(Object.keys(dto).sort()).toEqual(TOP_KEYS);
            expect(Object.keys(dto.sending).sort()).toEqual(SENDING_KEYS);
            expect(dto).toMatchObject({
                provider: 'github', issueUrl: `https://github.com/${l.repo}/issues/1`, canSync: true, reconcile: 'started',
                sending: { enabled: false, defaultOn: false, repoPublic: true, canPost: false, postAs: fx.ownerLogin },
            });
            expect(new Date(dto.syncedAt as string).toString()).not.toBe('Invalid Date');
            await reconcileFinished(l.taskId);
        });

        it('T-201 answers before the provider does and the comments arrive afterwards with a broadcast', async () => {
            const l = await linked();
            nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!)
                .delay(2000).reply(200, [gh(1), gh(2)]);
            const started = performance.now();
            const response = await external(l.taskId);
            expect(performance.now() - started).toBeLessThan(500);
            expect(response.data.response?.reconcile).toBe('started');
            expect(await commentsOfTask(l.taskId)).toEqual([]);

            await vi.waitFor(async () => expect(await commentsOfTask(l.taskId)).toHaveLength(2), { timeout: 8000 });
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts, taskId: l.taskId })).toHaveLength(1), { timeout: 3000 });
            await reconcileFinished(l.taskId);
        }, 15000);

        it('T-202 reconciles a task at most once per 10 minutes, failed attempts included', async () => {
            const l = await linked();
            listing(l, []);
            expect((await external(l.taskId)).data.response?.reconcile).toBe('started');
            await reconcileFinished(l.taskId);
            expect((await external(l.taskId, reader.auth)).data.response?.reconcile).toBe('throttled');

            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_synced_at: 9 * 60 + 59 } });
            expect((await external(l.taskId)).data.response?.reconcile).toBe('throttled');

            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_synced_at: 10 * 60 + 1 } });
            nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!).reply(502);
            expect((await external(l.taskId)).data.response?.reconcile).toBe('started');
            await reconcileFinished(l.taskId);
            expect((await external(l.taskId)).data.response?.reconcile).toBe('throttled');
        }, 15000);

        it('T-203 starts exactly one reconcile for five parallel openings', async () => {
            const l = await linked();
            listing(l, [gh(3)]);
            const responses = await Promise.all(Array.from({ length: 5 }, () => external(l.taskId)));
            const outcomes = responses.map((r) => r.data.response?.reconcile).sort();
            expect(outcomes).toEqual(['started', 'throttled', 'throttled', 'throttled', 'throttled']);
            await reconcileFinished(l.taskId);
            expect(await commentsOfTask(l.taskId)).toHaveLength(1);
        });

        it('T-204 is throttled while another reconcile holds the lease', async () => {
            const l = await linked();
            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_synced_at: 3600, comments_sync_lease_until: -60 } });
            expect((await external(l.taskId)).data.response?.reconcile).toBe('throttled');
        });

        it('T-205/G-4 answers null for an unlinked task, unavailable without credentials and for a turned-off integration', async () => {
            const unlinked = await fx.createTask(goalId);
            const none = await external(unlinked);
            expect(none.status).toBe(200);
            expect(none.data.response).toBeNull();

            const tokenless = await linked({ tokenless: true });
            expect((await external(tokenless.taskId)).data.response?.reconcile).toBe('unavailable');

            const off = await linked({ values: { is_active: false, comments_outbound_enabled: true } });
            expect((await external(off.taskId)).data.response).toMatchObject({
                canSync: false, reconcile: 'unavailable', sending: { enabled: true, canPost: false },
            });
        });

        it('T-206 reports visibility, who can post and how the caller is named', async () => {
            const values = { comments_outbound_enabled: true, comments_outbound_default_on: true };
            for (const [visibility, publicRepo] of [['private', false], ['internal', true], ['public', true], [null, true]] as const) {
                const l = await linked({ values: { ...values, repo_visibility: visibility }, tokenless: true });
                expect((await external(l.taskId)).data.response?.sending, String(visibility)).toMatchObject({ enabled: true, defaultOn: true, repoPublic: publicRepo });
            }
            const l = await linked({ values, tokenless: true });
            expect((await external(l.taskId, fx.owner)).data.response?.sending.canPost).toBe(false);
            expect((await external(l.taskId, poster.auth)).data.response?.sending.canPost).toBe(false);

            const withToken = await linked({ values });
            listing(withToken, []);
            const canPost = async (auth: SpecAuth) => (await external(withToken.taskId, auth)).data.response?.sending.canPost;
            expect(await canPost(fx.owner)).toBe(true);
            expect(await canPost(poster.auth)).toBe(true);
            expect(await canPost(writer.auth)).toBe(false);
            expect(await canPost(reader.auth)).toBe(false);
            expect(await canPost(tokNoPost)).toBe(false);
            await reconcileFinished(withToken.taskId);

            const alice = await fx.addMember({ label: 'alice', goalId, login: `alice${fx.run}`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
            expect((await external(l.taskId, alice.auth)).data.response?.sending.postAs).toBe(`alice${fx.run}`);
            const hidden = await fx.addMember({ label: 'hidden', goalId, login: `alice${fx.run}@corp.test`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
            const response = await external(l.taskId, hidden.auth);
            expect(response.data.response?.sending.postAs).toBe('A TaskView user');
            expect(JSON.stringify(response.data)).not.toContain('@corp');
        });

        it('T-207/T-208 refuses callers who cannot see comments and returns no body or integration internals', async () => {
            const l = await linked({ tokenless: true });
            await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '1', body: '<p>secret-208</p>' });
            expect((await external(l.taskId, noView.auth)).status).toBe(403);
            expect((await external(l.taskId, outsider.auth)).status).toBe(404);
            expect((await external(l.taskId, tokNoComment)).status).toBe(403);
            const foreign = await external(l.taskId, tokOtherGoal);
            expect(foreign.status).toBeGreaterThanOrEqual(400);
            expect(foreign.status).toBeLessThan(500);
            expect((await api.get(`/module/comments/task/${l.taskId}/external`)).status).toBe(401);

            const json = JSON.stringify((await external(l.taskId)).data);
            for (const word of ['secret-208', 'integrationId', 'token', 'webhook', 'installation']) expect(json).not.toContain(word);
        });

        it('T-209 reading the comment list never calls the provider', async () => {
            const l = await linked();
            expect((await api.get(`/module/comments/task/${l.taskId}`, fx.owner)).status).toBe(200);
            expect((await mappingColumns(l.taskId)).comments_synced_at).toBeNull();
        });

        it('T-210 upgrades the hook on the first reconcile of an integration that never checked comment events, once per 10 minutes', async () => {
            const l = await linked({ values: { comment_events: null, webhook_id: '55' }, webhookSecret: 'hook-secret' });
            nock(PROVIDER_API.github)
                .get(`/repos/${l.repo}/hooks/55`).reply(200, { id: 55, events: ['issues'], config: { url: 'https://api.test/module/integrations/webhook/github', content_type: 'json' } })
                .patch(`/repos/${l.repo}/hooks/55`, (body) => Array.isArray(body.add_events) && body.add_events.includes('issue_comment')).reply(200, { id: 55 });
            listing(l, []);
            await external(l.taskId);
            await reconcileFinished(l.taskId);
            expect((await integrationColumns(l.integrationId)).comment_events).toBe('subscribed');

            const failing = await linked({ values: { comment_events: null, webhook_id: '56' }, webhookSecret: 'hook-secret' });
            nock(PROVIDER_API.github)
                .get(`/repos/${failing.repo}/hooks/56`).reply(200, { id: 56, events: ['issues'], config: { url: 'https://api.test/x', content_type: 'json' } })
                .patch(`/repos/${failing.repo}/hooks/56`).reply(500);
            listing(failing, []);
            await external(failing.taskId);
            await reconcileFinished(failing.taskId);
            expect((await integrationColumns(failing.integrationId)).comment_events).toBeNull();

            const secondTask = await linkIssue({ integrationId: failing.integrationId, goalId, issueNumber: 2 });
            nockListing({ provider: 'github', repo: failing.repo, issueNumber: 2, pages: [[]] });
            await external(secondTask);
            await reconcileFinished(secondTask);
        }, 20000);
    });

    describe('C5: the Sync comments button', () => {
        it('T-211 reconciles inline and returns the counts', async () => {
            const l = await linked();
            listing(l, [gh(10), gh(11)]);
            const response = await syncNow(l.taskId, reader.auth);
            expect(response.status).toBe(200);
            const dto = response.data.response;
            expect(Object.keys(dto).sort()).toEqual(SYNC_KEYS);
            expect(dto).toMatchObject({ status: 'done', reason: null, imported: 2, updated: 0, deleted: 0 });
            expect(await commentsOfTask(l.taskId)).toHaveLength(2);
        });

        it('T-212 allows one press a minute per task, on its own clock (G-18)', async () => {
            const l = await linked();
            listing(l, []);
            expect((await syncNow(l.taskId)).status).toBe(200);
            const throttled = await syncNow(l.taskId);
            expect(throttled.status).toBe(429);
            const retryAfter = bodyOf<{ retryAfterSeconds: number }>(throttled.data).retryAfterSeconds;
            expect(retryAfter).toBeGreaterThanOrEqual(55);
            expect(retryAfter).toBeLessThanOrEqual(60);

            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_manual_synced_at: 59 } });
            expect((await syncNow(l.taskId)).status).toBe(429);
            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_manual_synced_at: 61 } });
            listing(l, []);
            expect((await syncNow(l.taskId)).status).toBe(200);
            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_manual_synced_at: 120, comments_synced_at: 120 } });
            listing(l, []);
            expect((await syncNow(l.taskId)).status).toBe(200);
        });

        it('G-18 opening the task does not block the button', async () => {
            const l = await linked();
            listing(l, []);
            expect((await external(l.taskId)).data.response?.reconcile).toBe('started');
            await reconcileFinished(l.taskId);
            listing(l, []);
            expect((await syncNow(l.taskId)).status).toBe(200);
        });

        it('T-213 answers in progress while another reconcile holds the lease', async () => {
            const l = await linked();
            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_sync_lease_until: -60 } });
            const response = await syncNow(l.taskId);
            expect(response.status).toBe(200);
            expect(response.data.response).toMatchObject({ status: 'in_progress', imported: 0, updated: 0, deleted: 0 });
        });

        it('T-214 reports provider failures in the result', async () => {
            const denied = await linked();
            nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: denied.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!).reply(401);
            expect((await syncNow(denied.taskId)).data.response).toMatchObject({ status: 'failed', reason: 'no_access' });

            const limited = await linked();
            nock(PROVIDER_API.github)
                .get(issueCommentsPath({ provider: 'github', repo: limited.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!)
                .reply(200, Array.from({ length: 100 }, (_, i) => gh(100 + i)))
                .get(issueCommentsPath({ provider: 'github', repo: limited.repo, issueNumber: 1 })).query(listPageQuery('github', 2)!)
                .reply(403, { message: 'rate' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60) });
            expect((await syncNow(limited.taskId)).data.response).toMatchObject({ status: 'partial', reason: 'rate_limited', imported: 100 });

            const broken = await linked();
            nock(PROVIDER_API.github).get(issueCommentsPath({ provider: 'github', repo: broken.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!).reply(502);
            expect((await syncNow(broken.taskId)).data.response).toMatchObject({ status: 'failed', reason: 'provider_error' });
        });

        it('T-215 stops at its 25 s budget with a partial result and no deletions (G-16)', async () => {
            const l = await linked();
            await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '9' });
            nock(PROVIDER_API.github)
                .get(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).query(listPageQuery('github', 1)!)
                .reply(() => {
                    vi.setSystemTime(Date.now() + 26_000);
                    return [200, Array.from({ length: 100 }, (_, i) => gh(300 + i))];
                });
            const response = await syncNow(l.taskId);
            expect(response.data.response).toMatchObject({ status: 'partial', reason: 'budget_exceeded', deleted: 0 });
            expect((await commentsOfTask(l.taskId)).find((r) => r.provider_comment_id === '9')?.deleted_at).toBeNull();
        });

        it('T-216/T-221 refuses an unlinked task, a turned-off integration and a deleted one', async () => {
            const unlinked = await fx.createTask(goalId);
            expect((await syncNow(unlinked)).status).toBe(409);
            const off = await linked({ values: { is_active: false } });
            expect((await syncNow(off.taskId)).status).toBe(409);

            const removed = await linked();
            const id = await insertImportedComment({ taskId: removed.taskId, provider: 'github', providerCommentId: '5' });
            const before = await commentsOfTask(removed.taskId);
            await Database.getInstance().query('DELETE FROM tasks.integrations WHERE id = $1', [removed.integrationId]);
            expect((await external(removed.taskId)).data.response).toBeNull();
            expect((await syncNow(removed.taskId)).status).toBe(409);
            expect((await commentsOfTask(removed.taskId)).map((r) => r.id)).toEqual([id]);
            expect(await commentsOfTask(removed.taskId)).toEqual(before);
        });

        it('T-217 guards the button like C4', async () => {
            const l = await linked({ tokenless: true });
            expect((await syncNow(l.taskId, noView.auth)).status).toBe(403);
            expect((await syncNow(l.taskId, outsider.auth)).status).toBe(404);
            expect((await syncNow(l.taskId, tokNoComment)).status).toBe(403);
            const foreign = await syncNow(l.taskId, tokOtherGoal);
            expect(foreign.status).toBeGreaterThanOrEqual(400);
            expect(foreign.status).toBeLessThan(500);
            expect((await api.post(`/module/comments/task/${l.taskId}/external/sync`)).status).toBe(401);
        });

        it.each(['abc', '-1', '0', '1.5', '2147483648'])('T-218 answers 4xx for the task id %s on both routes', async (id) => {
            for (const response of [await external(id), await syncNow(id)]) {
                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.status).toBeLessThan(500);
            }
        });

        it('T-219 shares the one-minute claim between a session and a token', async () => {
            const l = await linked();
            listing(l, []);
            expect((await syncNow(l.taskId)).status).toBe(200);
            expect((await syncNow(l.taskId, tokFull)).status).toBe(429);
        });

        it('T-220 removes a GitLab note deleted at the provider', async () => {
            const l = await linked({ provider: 'gitlab' });
            await insertImportedComment({ taskId: l.taskId, provider: 'gitlab', providerCommentId: '70' });
            listing(l, [], 'gitlab');
            nock(PROVIDER_API.gitlab).get(commentApiPath({ provider: 'gitlab', repo: l.repo, projectId: l.projectId, issueNumber: 1, commentId: 70 })).reply(404);
            expect((await syncNow(l.taskId)).data.response).toMatchObject({ status: 'done', deleted: 1 });
        });
    });

    describe('C5: per-user cap across tasks (B17)', () => {
        const presser = (label: string) =>
            fx.addMember({ label, goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });

        it('B17 lets one user press on ten tasks in a minute and answers 429 with a wait on the eleventh', async () => {
            const member = await presser('sweep');
            const tasks: Linked[] = [];
            for (let i = 0; i < 11; i++) tasks.push(await linked());
            for (const l of tasks.slice(0, 10)) {
                listing(l, []);
                expect((await syncNow(l.taskId, member.auth)).status).toBe(200);
            }
            const refused = await syncNow(tasks[10].taskId, member.auth);
            expect(refused.status).toBe(429);
            const retryAfter = bodyOf<{ retryAfterSeconds: number }>(refused.data).retryAfterSeconds;
            expect(retryAfter).toBeGreaterThanOrEqual(1);
            expect(retryAfter).toBeLessThanOrEqual(60);
            expect((await mappingColumns(tasks[10].taskId)).comments_manual_synced_at).toBeNull();

            expect(await countExternalActions({ userIds: [member.id], kind: 'sync' })).toBe(10);
            expect(refused.headers['retry-after']).toBeDefined();
            const other = await presser('sweep-other');
            listing(tasks[10], []);
            expect((await syncNow(tasks[10].taskId, other.auth)).status).toBe(200);
        }, 20000);

        it('B17 holds the cap for parallel presses on fifteen tasks', async () => {
            const member = await presser('burst');
            const tasks: Linked[] = [];
            for (let i = 0; i < 15; i++) tasks.push(await linked());
            for (const l of tasks) listing(l, []);
            const responses = await Promise.all(tasks.map((l) => syncNow(l.taskId, member.auth)));
            nock.cleanAll();
            const statuses = responses.map((r) => r.status);
            expect(statuses.filter((status) => status === 200).length, JSON.stringify(statuses)).toBe(10);
            expect(statuses.filter((status) => status === 429).length).toBe(5);
            expect(await countExternalActions({ userIds: [member.id], kind: 'sync' })).toBe(10);
            const refused = responses.find((r) => r.status === 429)!;
            expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
        }, 20000);
    });
});
