import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { $logger } from '../../../modules/logget';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import {
    CommentSpecFixtures,
    captureBroadcasts,
    commentLink,
    commentRow,
    commentWebhookPayload,
    commentsOfTask,
    insertIntegration,
    insertSentComment,
    integrationColumns,
    linkIssue,
    markerFor,
    postWebhook,
    rowCounts,
    setColumns,
    settle,
    spyOutboundEnqueue,
    syncedBroadcasts,
    webhookHeaders,
    type CapturedBroadcast,
    type CommentProviderName,
    type CommentWebhookRoute,
    type SpecMember,
} from './support';

const { sendAsync } = vi.hoisted(() => ({ sendAsync: vi.fn().mockResolvedValue(true) }));
vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync })),
}));

const port = 1864;
const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    timeout: 8000,
});

const SECRET = 'comment-webhook-secret';
const APP_SECRET = 'comment-app-webhook-secret';
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD } = GoalPermissions;
const stamp = Date.now();

type ProviderCase = { key: 'gh' | 'app' | 'gt' | 'gl'; route: CommentWebhookRoute; provider: CommentProviderName; label: string };
type Setup = { integrationId: number; repo: string; projectId: string; secret: string; installationId?: string; repoId?: string };
type DeliverArgs = {
    setup: Setup;
    route: CommentWebhookRoute;
    action: string;
    issueNumber: number;
    commentId: number | string;
    body?: string | null;
    login?: string;
    avatarUrl?: string | null;
    createdAt?: string;
    updatedAt?: string;
    pullRequest?: boolean;
    htmlUrl?: string;
    secret?: string;
    mutate?: (payload: Record<string, unknown>) => void;
};

const CASES: ProviderCase[] = [
    { key: 'gh', route: 'github', provider: 'github', label: 'GitHub' },
    { key: 'app', route: 'github-app', provider: 'github', label: 'GitHub App' },
    { key: 'gt', route: 'gitea', provider: 'gitea', label: 'Gitea' },
    { key: 'gl', route: 'gitlab', provider: 'gitlab', label: 'GitLab' },
];

const fx = new CommentSpecFixtures({ api, label: 'cwebhooks' });
let server: http.Server;
let goalId = 0;
let goalB = 0;
let reader: SpecMember;
let noView: SpecMember;
let noWatch: SpecMember;
let otherGoalMember: SpecMember;
let broadcasts: CapturedBroadcast[];
let issueSeq = 0;
let idSeq = 100_000_000;
const nextIssue = () => ++issueSeq;
const nextId = () => ++idSeq;

function payloadFor(args: DeliverArgs) {
    const payload = commentWebhookPayload({
        route: args.route, action: args.action, repo: args.setup.repo, repoId: args.setup.repoId, installationId: args.setup.installationId,
        projectId: args.setup.projectId, issueNumber: args.issueNumber, commentId: args.commentId, body: args.body === undefined ? '**hi**' : args.body,
        login: args.login, avatarUrl: args.avatarUrl, createdAt: args.createdAt, updatedAt: args.updatedAt, pullRequest: args.pullRequest, htmlUrl: args.htmlUrl,
    }) as Record<string, unknown>;
    args.mutate?.(payload);
    return payload;
}

async function deliver(args: DeliverArgs) {
    const body = payloadFor(args);
    return postWebhook({ api, route: args.route, body, headers: webhookHeaders({ route: args.route, body, secret: args.secret ?? args.setup.secret }) });
}

async function setupFor(c: ProviderCase, projectId = goalId, secret = SECRET): Promise<Setup> {
    const repo = `cwh-${c.key}/repo-${stamp}-${++issueSeq}`;
    const gitlabProject = String(800_000_000 + Math.floor(Math.random() * 100_000_000));
    if (c.key === 'app') {
        const repoId = `5${stamp % 1_000_000}${issueSeq}`;
        const installationId = `7${stamp % 1_000_000}${issueSeq}`;
        const integrationId = await insertIntegration({ provider: 'github', projectId, repoFullName: repo, repoExternalId: repoId, authType: 'github_app', installationId });
        return { integrationId, repo, projectId: gitlabProject, secret: APP_SECRET, installationId, repoId };
    }
    const integrationId = await insertIntegration({
        provider: c.provider, projectId, repoFullName: repo, repoExternalId: c.provider === 'gitlab' ? gitlabProject : null, webhookSecret: secret,
    });
    return { integrationId, repo, projectId: gitlabProject, secret };
}

const utc = async (commentId: number, column: 'created_at' | 'edited_at' | 'provider_updated_at') => {
    const result = await Database.getInstance().query<{ v: string | null }>(
        `SELECT to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS') AS v FROM tv_comments.comments WHERE id = $1`,
        [commentId],
    );
    return result.rows[0].v;
};
const liveOf = async (taskId: number) => (await commentsOfTask(taskId)).filter((row) => row.deleted_at === null);
const waitForSynced = async (taskId: number, count = 1) => {
    await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts, taskId }).length).toBeGreaterThanOrEqual(count), { timeout: 3000 });
    return syncedBroadcasts({ captured: broadcasts, taskId });
};

describe('Issue comment webhooks', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        Object.assign(process.env, {
            GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
            GITHUB_APP_CLIENT_SECRET: 'app-secret',
            GITHUB_APP_SLUG: 'taskview-test',
            GITHUB_APP_PRIVATE_KEY: 'not-used-by-this-spec',
            GITHUB_APP_WEBHOOK_SECRET: APP_SECRET,
            GITHUB_APP_CALLBACK_URL: `http://localhost:${port}/module/integrations/oauth/github/callback`,
        });
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        broadcasts = captureBroadcasts();
        await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('cwebhooks');
        goalB = await fx.createGoal('cwebhooks-b');
        reader = await fx.addMember({ label: 'reader', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
        noView = await fx.addMember({ label: 'noview', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD] });
        noWatch = await fx.addMember({ label: 'nowatch', goalId, permissions: [COMMENT_CAN_VIEW] });
        otherGoalMember = await fx.addMember({ label: 'othergoal', goalId: goalB, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
    }, 60000);

    afterEach(() => {
        expect(nock.pendingMocks()).toEqual([]);
        nock.cleanAll();
        vi.useRealTimers();
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe.each(CASES)('$label', (c) => {
        let setup: Setup;
        const deletesByWebhook = c.provider !== 'gitlab';

        beforeAll(async () => {
            setup = await setupFor(c);
        });

        beforeEach(() => {
            sendAsync.mockClear();
        });

        it(`T-110.${c.key} imports a new comment with its author, time and a link built from the database`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = 123456789;
            const response = await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, login: 'octo', createdAt: '2026-01-01T10:00:00Z', htmlUrl: 'https://evil.example/x' });
            expect(response.status).toBe(200);

            const rows = await commentsOfTask(taskId);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
                origin: 'provider', provider: c.provider, provider_comment_id: '123456789', author_id: null, external_login: 'octo',
                body: '<p><strong>hi</strong></p>', external_url: commentLink({ provider: c.provider, repo: setup.repo, issueNumber, commentId }),
            });
            expect(await utc(rows[0].id, 'created_at')).toBe('2026-01-01T10:00:00');
        });

        it(`T-111.${c.key} broadcasts one sync event to the viewers of the goal, with no body or login`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const before = broadcasts.length;
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: nextId(), body: 'secret-111', login: 'login-111' });
            const [synced] = await waitForSynced(taskId);
            const id = (await commentsOfTask(taskId))[0].id;

            expect(Object.keys(synced.data).sort()).toEqual(['event', 'goalId', 'marksChanged', 'rootIds', 'taskId']);
            expect(synced.data).toMatchObject({ goalId, taskId, rootIds: [id], marksChanged: false });
            expect(synced.userIds).toEqual(expect.arrayContaining([fx.ownerId, reader.id]));
            for (const excluded of [noView.id, noWatch.id, otherGoalMember.id]) expect(synced.userIds).not.toContain(excluded);
            await settle(200);
            const mine = broadcasts.slice(before).filter((b) => b.data.taskId === taskId);
            expect(mine.filter((b) => b.event === 'comments.synced')).toHaveLength(1);
            expect(mine.some((b) => b.event === 'comments.changed')).toBe(false);
            expect(JSON.stringify(mine)).not.toContain('secret-111');
            expect(JSON.stringify(mine)).not.toContain('login-111');
        });

        it(`T-112.${c.key} sends no notification, mention or e-mail`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const body = `<span data-type="mention" data-id="${fx.ownerId}" data-label="o" class="mention">@o</span> @${fx.ownerLogin}`;
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: nextId(), body });
            await settle();
            const ids = (await commentsOfTask(taskId)).map((row) => row.id);
            expect(ids).toHaveLength(1);
            expect(await rowCounts({ taskId, commentIds: ids })).toEqual({ mentions: 0, notifications: 0, taskStates: 0 });
            expect(sendAsync).not.toHaveBeenCalled();
        });

        it(`T-113/T-114.${c.key} applies a newer edit to the same row and ignores a newer one with the same text`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1', createdAt: '2026-01-01T10:00:00Z' });
            const id = (await commentsOfTask(taskId))[0].id;
            const sent = broadcasts.length;

            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v2', createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-01T11:00:00Z' });
            const edited = await commentRow(id);
            expect(edited.body).toBe('<p>v2</p>');
            expect(edited.edited_at).not.toBeNull();
            expect(await utc(id, 'created_at')).toBe('2026-01-01T10:00:00');
            expect(await commentsOfTask(taskId)).toHaveLength(1);
            await vi.waitFor(() => expect(broadcasts.slice(sent).some((b) => b.event === 'comments.synced' && (b.data.rootIds as number[] | null)?.includes(id))).toBe(true));

            const editedAt = await utc(id, 'edited_at');
            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v2', updatedAt: '2026-01-01T12:00:00Z' });
            expect(await utc(id, 'provider_updated_at')).toBe('2026-01-01T12:00:00');
            expect(await utc(id, 'edited_at')).toBe(editedAt);
        });

        it(`T-115.${c.key} never lets an older edit overwrite a newer one`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1', updatedAt: '2026-01-01T10:00:00Z' });
            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v3', updatedAt: '2026-01-01T13:00:00Z' });
            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v2', updatedAt: '2026-01-01T12:00:00Z' });
            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'other', updatedAt: '2026-01-01T13:00:00Z' });
            const rows = await commentsOfTask(taskId);
            expect(rows.map((row) => row.body)).toEqual(['<p>v3</p>']);
        });

        it(`T-116.${c.key} ends on the newest text after parallel edits in random order`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 't0', updatedAt: '2026-01-01T10:00:00Z' });
            const order = [3, 1, 5, 2, 4];
            await Promise.all(order.map((n) => deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: `t${n}`, updatedAt: `2026-01-01T1${n}:00:00Z` })));
            expect((await commentsOfTask(taskId)).map((row) => row.body)).toEqual(['<p>t5</p>']);
        });

        it(`T-117.${c.key} never duplicates a replayed comment, in series or in parallel, and keeps a later edit`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' });
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' });
            const responses = await Promise.all(Array.from({ length: 5 }, () => deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' })));
            expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
            expect(await commentsOfTask(taskId)).toHaveLength(1);

            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v2', updatedAt: '2026-06-01T10:00:00Z' });
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' });
            expect((await commentsOfTask(taskId)).map((row) => row.body)).toEqual(['<p>v2</p>']);
        });

        it(`T-122.${c.key} keeps pin and decision through a provider edit and reports the marks`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1', updatedAt: '2026-01-01T10:00:00Z' });
            const id = (await commentsOfTask(taskId))[0].id;
            await setColumns({ table: 'tv_comments.comments', id, values: { pinned_by: fx.ownerId, decided_by: fx.ownerId }, secondsAgo: { pinned_at: 0, decided_at: 0 } });
            const sent = broadcasts.length;

            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'v2', updatedAt: '2026-01-01T11:00:00Z' });
            const row = await commentRow(id);
            expect(row.pinned_at).not.toBeNull();
            expect(row.decided_at).not.toBeNull();
            expect(row.edited_at).not.toBeNull();
            await vi.waitFor(() => expect(broadcasts.slice(sent).some((b) => b.event === 'comments.synced' && b.data.taskId === taskId && b.data.marksChanged === true)).toBe(true));
        });

        it(`T-150.${c.key} imports an empty body as an empty live comment`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: nextId(), body: '' });
            const rows = await commentsOfTask(taskId);
            expect(rows).toHaveLength(1);
            expect(rows[0].deleted_at).toBeNull();
            expect(['', '<p></p>']).toContain(rows[0].body);
        });

        it(`T-139.${c.key} ignores the link in the payload and builds it from the base and the stored repository`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, htmlUrl: 'javascript:alert(1)', mutate: (p) => {
                const attrs = p.object_attributes as Record<string, unknown> | undefined;
                if (attrs) attrs.url = 'https://evil.example/x';
            } });
            expect((await commentsOfTask(taskId))[0].external_url).toBe(commentLink({ provider: c.provider, repo: setup.repo, issueNumber, commentId }));
        });

        it(`T-151.${c.key} drops an unsafe avatar, keeps markup in a login as text and caps its length`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: nextId(), login: '<img src=x onerror=alert(1)>', avatarUrl: 'javascript:alert(1)' });
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: nextId(), login: 'l'.repeat(300) });
            const rows = await commentsOfTask(taskId);
            expect(rows[0].external_login).toBe('<img src=x onerror=alert(1)>');
            expect(rows[0].external_avatar_url).toBeNull();
            expect(rows[1].external_login).toHaveLength(255);
        });

        it(`T-140/T-145.${c.key} changes nothing for actions it does not handle`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' });
            const before = await commentsOfTask(taskId);
            const sent = broadcasts.length;
            const actions = c.provider === 'gitlab' ? ['delete'] : ['pinned', 'unpinned', 'transferred'];
            for (const action of actions) {
                const response = await deliver({ setup, route: c.route, action, issueNumber, commentId, body: 'changed', updatedAt: '2030-01-01T00:00:00Z' });
                expect(response.status).toBe(200);
            }
            await settle(200);
            expect(await commentsOfTask(taskId)).toEqual(before);
            expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId })).toEqual([]);
        });

        it.runIf(deletesByWebhook)(`T-118/T-120/T-121.${c.key} tombstones a deleted comment for good`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'v1' });
            const id = (await commentsOfTask(taskId))[0].id;
            const sent = broadcasts.length;

            expect((await deliver({ setup, route: c.route, action: 'deleted', issueNumber, commentId })).status).toBe(200);
            expect(await commentRow(id)).toMatchObject({
                body: '', body_text: '', external_login: '', external_avatar_url: null, provider: c.provider, provider_comment_id: String(commentId),
            });
            expect((await commentRow(id)).deleted_at).not.toBeNull();
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId }).length).toBe(1));
            const list = await api.get(`/module/comments/task/${taskId}`, fx.owner);
            expect(list.data.response.items).toEqual([]);

            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId, body: 'back' });
            await deliver({ setup, route: c.route, action: 'edited', issueNumber, commentId, body: 'future', updatedAt: '2099-01-01T00:00:00Z' });
            expect(await liveOf(taskId)).toEqual([]);

            const never = nextId();
            await deliver({ setup, route: c.route, action: 'deleted', issueNumber, commentId: never });
            const tombstone = (await commentsOfTask(taskId)).find((row) => row.provider_comment_id === String(never));
            expect(tombstone?.deleted_at).not.toBeNull();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId: never, body: 'late' });
            expect(await liveOf(taskId)).toEqual([]);
        });

        it.runIf(deletesByWebhook)(`T-119.${c.key} clears marks of a deleted comment and keeps its TaskView replies`, async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: setup.integrationId, goalId, issueNumber });
            const commentId = nextId();
            await deliver({ setup, route: c.route, action: 'created', issueNumber, commentId });
            const id = (await commentsOfTask(taskId))[0].id;
            const reply = await api.post(`/module/comments/task/${taskId}`, { body: '<p>reply</p>', parentId: id }, fx.owner);
            expect(reply.status).toBe(200);
            await setColumns({ table: 'tv_comments.comments', id, values: { pinned_by: fx.ownerId, decided_by: fx.ownerId }, secondsAgo: { pinned_at: 0, decided_at: 0 } });
            const sent = broadcasts.length;

            await deliver({ setup, route: c.route, action: 'deleted', issueNumber, commentId });
            const row = await commentRow(id);
            expect([row.pinned_at, row.decided_at]).toEqual([null, null]);
            expect((await commentRow(reply.data.response.id)).deleted_at).toBeNull();
            const list = await api.get(`/module/comments/task/${taskId}`, fx.owner);
            expect(list.data.response.items[0]).toMatchObject({ id, deleted: true });
            await vi.waitFor(() => expect(broadcasts.slice(sent).some((b) => b.event === 'comments.synced' && b.data.taskId === taskId && b.data.marksChanged === true)).toBe(true));
        });

        describe('comments sent from TaskView', () => {
            let sender: Setup;
            let taskId = 0;
            let issueNumber = 0;

            beforeAll(async () => {
                sender = await setupFor(c);
                await setColumns({ table: 'tasks.integrations', id: sender.integrationId, values: { comments_outbound_enabled: true } });
                issueNumber = nextIssue();
                taskId = await linkIssue({ integrationId: sender.integrationId, goalId, issueNumber });
            });

            const pendingSent = () => insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'pending', attemptedSecondsAgo: 0, attemptVersion: 0 });

            it(`T-157/T-158.${c.key} adopts a delivery that carries the marker of a pending comment, once`, async () => {
                const sentId = await pendingSent();
                const count = (await commentsOfTask(taskId)).length;
                const commentId = nextId();
                const body = `**alice** via TaskView\n\nHi\n\n${await markerFor({ taskId, commentId: sentId })}`;
                const sent = broadcasts.length;

                expect((await deliver({ setup: sender, route: c.route, action: 'created', issueNumber, commentId, body })).status).toBe(200);
                expect(await commentsOfTask(taskId)).toHaveLength(count);
                expect(await commentRow(sentId)).toMatchObject({
                    provider_comment_id: String(commentId), outbound_status: 'posted', outbound_posted_version: 0,
                    external_url: commentLink({ provider: c.provider, repo: sender.repo, issueNumber, commentId }),
                });
                await vi.waitFor(() => expect(broadcasts.slice(sent).some((b) => b.event === 'comments.synced' && (b.data.rootIds as number[] | null)?.includes(sentId))).toBe(true));
                expect(await rowCounts({ taskId, commentIds: [sentId] })).toMatchObject({ notifications: 0 });

                const snapshot = await commentRow(sentId);
                await deliver({ setup: sender, route: c.route, action: 'created', issueNumber, commentId, body });
                await Promise.all(Array.from({ length: 5 }, () => deliver({ setup: sender, route: c.route, action: 'created', issueNumber, commentId, body })));
                expect(await commentsOfTask(taskId)).toHaveLength(count);
                expect(await commentRow(sentId)).toEqual(snapshot);
            });

            it(`T-159.${c.key} imports a delivery whose marker does not belong to a pending comment of this task`, async () => {
                const sentId = await pendingSent();
                const marker = await markerFor({ taskId, commentId: sentId });
                const forged = marker.replace(/:([0-9a-f]{24}) -->$/, (_m, mac: string) => `:${(mac.startsWith('0') ? '1' : '0') + mac.slice(1)} -->`);

                const otherIssue = nextIssue();
                const otherTask = await linkIssue({ integrationId: sender.integrationId, goalId, issueNumber: otherIssue });
                const elsewhere = await insertSentComment({ taskId: otherTask, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'pending', attemptedSecondsAgo: 0 });

                const foreignSetup = await setupFor(c, goalB);
                const foreignTask = await linkIssue({ integrationId: foreignSetup.integrationId, goalId: goalB, issueNumber: 1 });
                const foreign = await insertSentComment({ taskId: foreignTask, integrationId: foreignSetup.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'pending', attemptedSecondsAgo: 0 });

                const postedSent = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(nextId()) });
                const native = (await api.post(`/module/comments/task/${taskId}`, { body: '<p>native</p>' }, fx.owner)).data.response.id as number;

                const unattempted = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'pending', attemptedSecondsAgo: null });

                const markers = [
                    forged,
                    await markerFor({ taskId: otherTask, commentId: elsewhere }),
                    await markerFor({ taskId, commentId: elsewhere }),
                    await markerFor({ taskId: foreignTask, commentId: foreign }),
                    await markerFor({ taskId, commentId: foreign }),
                    await markerFor({ taskId, commentId: postedSent }),
                    await markerFor({ taskId, commentId: native }),
                    await markerFor({ taskId, commentId: unattempted }),
                ];
                const referenced = [sentId, elsewhere, foreign, postedSent, native, unattempted];
                const before = await Promise.all(referenced.map((id) => commentRow(id)));
                for (const m of markers) {
                    const commentId = nextId();
                    await deliver({ setup: sender, route: c.route, action: 'created', issueNumber, commentId, body: `from outside\n\n${m}` });
                    const row = (await commentsOfTask(taskId)).find((r) => r.provider_comment_id === String(commentId));
                    expect(row?.origin, m).toBe('provider');
                    expect(row?.body).not.toContain('taskview:');
                }
                expect(await Promise.all(referenced.map((id) => commentRow(id)))).toEqual(before);
            });

            it(`T-160.${c.key} ignores a provider edit of a comment TaskView posted`, async () => {
                const providerId = nextId();
                const sentId = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(providerId), body: '<p>ours</p>' });
                const before = await commentRow(sentId);
                const sent = broadcasts.length;
                await deliver({ setup: sender, route: c.route, action: 'edited', issueNumber, commentId: providerId, body: 'theirs', updatedAt: '2030-01-01T00:00:00Z' });
                await settle(200);
                expect(await commentRow(sentId)).toEqual(before);
                expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId })).toEqual([]);
            });

            it.runIf(deletesByWebhook)(`T-161.${c.key} marks a posted comment deleted on the provider and keeps it`, async () => {
                const providerId = nextId();
                const url = commentLink({ provider: c.provider, repo: sender.repo, issueNumber, commentId: providerId });
                const sentId = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(providerId), url, body: '<p>kept</p>' });
                const sent = broadcasts.length;
                await deliver({ setup: sender, route: c.route, action: 'deleted', issueNumber, commentId: providerId });
                expect(await commentRow(sentId)).toMatchObject({ body: '<p>kept</p>', deleted_at: null, outbound_status: 'deleted_remote' });
                const dto = await api.get(`/module/comments/${sentId}`, fx.owner);
                expect(dto.data.response.outbound).toMatchObject({ status: 'deletedOnProvider', url });
                await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId })).toHaveLength(1));

                const locallyDeleted = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(nextId()), deleted: true });
                const snapshot = await commentRow(locallyDeleted);
                await deliver({ setup: sender, route: c.route, action: 'deleted', issueNumber, commentId: snapshot.provider_comment_id as string });
                expect(await commentRow(locallyDeleted)).toEqual(snapshot);
            });

            it.runIf(c.provider === 'gitlab')('T-162.gl marks a posted note deleted on the provider when it turns internal, system or confidential', async () => {
                for (const flag of ['internal', 'system', 'confidential'] as const) {
                    const providerId = nextId();
                    const sentId = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: 'gitlab', status: 'posted', providerCommentId: String(providerId) });
                    await deliver({ setup: sender, route: c.route, action: 'edited', issueNumber, commentId: providerId, updatedAt: '2030-01-01T00:00:00Z', mutate: (p) => {
                        (p.object_attributes as Record<string, unknown>)[flag] = true;
                    } });
                    expect((await commentRow(sentId)).outbound_status, flag).toBe('deleted_remote');
                }
            });

            it(`T-163.${c.key} still recognises its own comments after sending was turned off`, async () => {
                const providerId = nextId();
                const sentId = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(providerId) });
                await setColumns({ table: 'tasks.integrations', id: sender.integrationId, values: { comments_outbound_enabled: false } });
                try {
                    const count = (await commentsOfTask(taskId)).length;
                    await deliver({ setup: sender, route: c.route, action: 'created', issueNumber, commentId: providerId, body: 'echo' });
                    expect(await commentsOfTask(taskId)).toHaveLength(count);
                    expect((await commentRow(sentId)).outbound_status).toBe('posted');
                } finally {
                    await setColumns({ table: 'tasks.integrations', id: sender.integrationId, values: { comments_outbound_enabled: true } });
                }
            });

            it.runIf(deletesByWebhook)(`T-163.${c.key} marks its own comment deleted on the provider after sending was turned off`, async () => {
                const providerId = nextId();
                const sentId = await insertSentComment({ taskId, integrationId: sender.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: String(providerId) });
                await setColumns({ table: 'tasks.integrations', id: sender.integrationId, values: { comments_outbound_enabled: false } });
                try {
                    await deliver({ setup: sender, route: c.route, action: 'deleted', issueNumber, commentId: providerId });
                    expect((await commentRow(sentId)).outbound_status).toBe('deleted_remote');
                } finally {
                    await setColumns({ table: 'tasks.integrations', id: sender.integrationId, values: { comments_outbound_enabled: true } });
                }
            });
        });
    });

    describe('authenticity', () => {
        let gh: Setup;
        let gt: Setup;
        let gl: Setup;
        let app: Setup;
        let ghTask = 0;

        beforeAll(async () => {
            gh = await setupFor(CASES[0]);
            app = await setupFor(CASES[1]);
            gt = await setupFor(CASES[2]);
            gl = await setupFor(CASES[3]);
            ghTask = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 1 });
            await linkIssue({ integrationId: gt.integrationId, goalId, issueNumber: 1 });
            await linkIssue({ integrationId: gl.integrationId, goalId, issueNumber: 1 });
            await linkIssue({ integrationId: app.integrationId, goalId, issueNumber: 1 });
            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 11, body: 'original' });
        });

        it('T-123 refuses deliveries without a signature or token, before anything else', async () => {
            const before = await commentsOfTask(ghTask);
            for (const [route, setup] of [['github', gh], ['gitea', gt], ['gitlab', gl], ['github-app', app]] as const) {
                const body = payloadFor({ setup, route, action: 'created', issueNumber: 1, commentId: 12 });
                const event: Record<string, string> = route === 'gitea' ? { 'X-Gitea-Event': 'issue_comment' } : route === 'gitlab' ? { 'X-Gitlab-Event': 'Note Hook' } : { 'X-GitHub-Event': 'issue_comment' };
                expect((await postWebhook({ api, route, body, headers: event })).status, route).toBe(401);
            }
            expect(await commentsOfTask(ghTask)).toEqual(before);
        });

        it('T-124/T-127 refuses a wrong secret and a tampered body, also for edits and deletes', async () => {
            const before = await commentsOfTask(ghTask);
            for (const action of ['created', 'edited', 'deleted']) {
                const response = await deliver({ setup: gh, route: 'github', action, issueNumber: 1, commentId: 11, body: 'evil', updatedAt: '2030-01-01T00:00:00Z', secret: 'wrong' });
                expect(response.status).toBe(401);
            }
            const signed = payloadFor({ setup: gh, route: 'github', action: 'edited', issueNumber: 1, commentId: 11, body: 'привет 🎉', updatedAt: '2030-01-01T00:00:00Z' });
            const tampered = payloadFor({ setup: gh, route: 'github', action: 'edited', issueNumber: 1, commentId: 11, body: 'привет 🎊', updatedAt: '2030-01-01T00:00:00Z' });
            expect((await postWebhook({ api, route: 'github', body: tampered, headers: webhookHeaders({ route: 'github', body: signed, secret: SECRET }) })).status).toBe(401);
            expect(await commentsOfTask(ghTask)).toEqual(before);
            expect((await postWebhook({ api, route: 'github', body: signed, headers: webhookHeaders({ route: 'github', body: signed, secret: SECRET }) })).status).toBe(200);
            expect((await commentsOfTask(ghTask))[0].body).toBe('<p>привет 🎉</p>');
        });

        it('T-125 keeps the App secret and the OAuth secret apart', async () => {
            const appBody = payloadFor({ setup: app, route: 'github-app', action: 'created', issueNumber: 1, commentId: 13 });
            expect((await postWebhook({ api, route: 'github-app', body: appBody, headers: webhookHeaders({ route: 'github-app', body: appBody, secret: SECRET }) })).status).toBe(401);
            const ghBody = payloadFor({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 13 });
            expect((await postWebhook({ api, route: 'github', body: ghBody, headers: webhookHeaders({ route: 'github', body: ghBody, secret: APP_SECRET }) })).status).toBe(401);
        });

        it('T-126 refuses a GitLab token off by one character, or empty', async () => {
            for (const token of [SECRET.slice(0, -1) + 'X', '']) {
                const response = await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber: 1, commentId: 14, secret: token });
                expect(response.status).toBe(401);
            }
        });
    });

    describe('routing', () => {
        it('T-128/T-129/T-130 lets a delivery reach only the integration whose secret signed it', async () => {
            const repo = `cwh-shared/repo-${stamp}`;
            const aId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: repo, webhookSecret: 'secret-a' });
            const bNoSecret = await insertIntegration({ provider: 'github', projectId: goalB, repoFullName: repo });
            const bId = await insertIntegration({ provider: 'github', projectId: goalB, repoFullName: repo, webhookSecret: 'secret-b' });
            const taskA = await linkIssue({ integrationId: aId, goalId, issueNumber: 1 });
            const taskBNone = await linkIssue({ integrationId: bNoSecret, goalId: goalB, issueNumber: 1 });
            const taskB = await linkIssue({ integrationId: bId, goalId: goalB, issueNumber: 1 });
            const setupA: Setup = { integrationId: aId, repo, projectId: '0', secret: 'secret-a' };
            const setupB: Setup = { integrationId: bId, repo, projectId: '0', secret: 'secret-b' };

            await deliver({ setup: setupA, route: 'github', action: 'created', issueNumber: 1, commentId: 900 });
            expect(await commentsOfTask(taskA)).toHaveLength(1);
            expect(await commentsOfTask(taskBNone)).toHaveLength(0);
            expect(await commentsOfTask(taskB)).toHaveLength(0);

            await deliver({ setup: setupB, route: 'github', action: 'created', issueNumber: 1, commentId: 900 });
            expect(await commentsOfTask(taskB)).toHaveLength(1);
            await deliver({ setup: setupB, route: 'github', action: 'deleted', issueNumber: 1, commentId: 900 });
            expect(await liveOf(taskA)).toHaveLength(1);
            expect(await liveOf(taskB)).toHaveLength(0);
        });

        it('T-131 ignores the same repository id coming from another installation', async () => {
            const app = await setupFor(CASES[1]);
            const taskId = await linkIssue({ integrationId: app.integrationId, goalId, issueNumber: 1 });
            const response = await deliver({ setup: { ...app, installationId: `9${stamp % 1_000_000}` }, route: 'github-app', action: 'created', issueNumber: 1, commentId: 901 });
            expect(response.status).toBe(200);
            expect(await commentsOfTask(taskId)).toEqual([]);
        });

        it('T-132/T-154 imports nothing for a turned-off integration and leaves its rows as they are', async () => {
            const gh = await setupFor(CASES[0]);
            const app = await setupFor(CASES[1]);
            const ghTask = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 1 });
            const appTask = await linkIssue({ integrationId: app.integrationId, goalId, issueNumber: 1 });
            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 902 });
            const before = await commentsOfTask(ghTask);
            await setColumns({ table: 'tasks.integrations', id: gh.integrationId, values: { is_active: false } });
            await setColumns({ table: 'tasks.integrations', id: app.integrationId, values: { is_active: false } });

            expect((await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 903 })).status).toBe(404);
            expect((await deliver({ setup: gh, route: 'github', action: 'edited', issueNumber: 1, commentId: 902, body: 'x', updatedAt: '2030-01-01T00:00:00Z' })).status).toBe(404);
            expect((await deliver({ setup: app, route: 'github-app', action: 'created', issueNumber: 1, commentId: 904 })).status).toBe(200);
            expect(await commentsOfTask(ghTask)).toEqual(before);
            expect(await commentsOfTask(appTask)).toEqual([]);
        });

        it('T-133 does not follow a task that moved to another goal', async () => {
            const gh = await setupFor(CASES[0]);
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 1 });
            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 905, body: 'v1' });
            await Database.getInstance().query('UPDATE tasks.tasks SET goal_id = $1 WHERE id = $2', [goalB, taskId]);
            const before = await commentsOfTask(taskId);

            await deliver({ setup: gh, route: 'github', action: 'edited', issueNumber: 1, commentId: 905, body: 'v2', updatedAt: '2030-01-01T00:00:00Z' });
            await deliver({ setup: gh, route: 'github', action: 'deleted', issueNumber: 1, commentId: 905 });
            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 906 });
            expect(await commentsOfTask(taskId)).toEqual(before);
        });

        it('T-134/T-135 answers 200 and imports nothing for a deleted task, a drifted mapping or an unmapped issue', async () => {
            const gh = await setupFor(CASES[0]);
            const drifted = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 2 });
            await Database.getInstance().query('UPDATE tasks.tasks SET goal_id = $1 WHERE id = $2', [goalB, drifted]);
            for (const issueNumber of [2, 999]) {
                const response = await deliver({ setup: gh, route: 'github', action: 'created', issueNumber, commentId: 907 + issueNumber });
                expect(response.status).toBe(200);
            }
            expect(await commentsOfTask(drifted)).toEqual([]);

            const unknownRepo = { ...gh, repo: `nobody/connected-${stamp}` };
            expect((await deliver({ setup: unknownRepo, route: 'github', action: 'created', issueNumber: 1, commentId: 908 })).status).toBe(404);
            const app = await setupFor(CASES[1]);
            expect((await deliver({ setup: { ...app, repoId: '1', repo: 'nobody/else' }, route: 'github-app', action: 'created', issueNumber: 1, commentId: 909 })).status).toBe(200);
        });

        it('T-136/T-137/T-138 never imports pull or merge request comments', async () => {
            const gh = await setupFor(CASES[0]);
            const app = await setupFor(CASES[1]);
            const gt = await setupFor(CASES[2]);
            const gl = await setupFor(CASES[3]);
            const tasks = await Promise.all([gh, app, gt, gl].map((s) => linkIssue({ integrationId: s.integrationId, goalId, issueNumber: 1 })));

            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 910, pullRequest: true });
            await deliver({ setup: app, route: 'github-app', action: 'created', issueNumber: 1, commentId: 911, pullRequest: true });
            await deliver({ setup: gt, route: 'gitea', action: 'created', issueNumber: 1, commentId: 912, pullRequest: true });
            await deliver({ setup: gt, route: 'gitea', action: 'created', issueNumber: 1, commentId: 913, mutate: (p) => { p.is_pull = true; } });
            for (const noteableType of ['MergeRequest', 'Commit', 'Snippet']) {
                const body = { ...payloadFor({ setup: gl, route: 'gitlab', action: 'create', issueNumber: 1, commentId: 914 }) };
                const attrs = body.object_attributes as Record<string, unknown>;
                attrs.noteable_type = noteableType;
                delete body.issue;
                body.merge_request = { iid: 1 };
                await postWebhook({ api, route: 'gitlab', body, headers: webhookHeaders({ route: 'gitlab', body, secret: SECRET }) });
            }
            for (const taskId of tasks) expect(await commentsOfTask(taskId)).toEqual([]);
        });

        it('T-155 keeps the rows of a deleted integration and answers its deliveries with 404', async () => {
            const gh = await setupFor(CASES[0]);
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 1 });
            await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 915 });
            const before = await commentsOfTask(taskId);
            const removed = await api.delete('/module/integrations', { ...fx.owner, data: { id: gh.integrationId } });
            expect(removed.status).toBe(200);
            expect((await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 916 })).status).toBe(404);
            expect(await commentsOfTask(taskId)).toEqual(before);
        });

        it('T-156 marks the App as subscribed to comment events once a delivery is accepted', async () => {
            const app = await setupFor(CASES[1]);
            await linkIssue({ integrationId: app.integrationId, goalId, issueNumber: 1 });
            expect((await integrationColumns(app.integrationId)).comment_events).toBeNull();
            await deliver({ setup: app, route: 'github-app', action: 'created', issueNumber: 1, commentId: 917 });
            const listed = await api.get(`/module/integrations?projectId=${goalId}`, fx.owner);
            const item = (listed.data.response as { id: number; commentEvents: string | null }[]).find((i) => i.id === app.integrationId);
            expect(item?.commentEvents).toBe('subscribed');
        });
    });

    describe('GitLab filters', () => {
        let gl: Setup;
        beforeAll(async () => {
            gl = await setupFor(CASES[3]);
        });

        it('T-141/T-142 skips system, internal and confidential notes and notes of confidential issues', async () => {
            const taskId = await linkIssue({ integrationId: gl.integrationId, goalId, issueNumber: nextIssue() });
            const issueNumber = (await Database.getInstance().query<{ issue_number: number }>('SELECT issue_number FROM tasks.integration_task_map WHERE task_id = $1', [taskId])).rows[0].issue_number;
            const variants: Array<(p: Record<string, unknown>) => void> = [
                (p) => { (p.object_attributes as Record<string, unknown>).system = true; },
                (p) => { (p.object_attributes as Record<string, unknown>).internal = true; },
                (p) => { (p.object_attributes as Record<string, unknown>).confidential = true; },
                (p) => { p.event_type = 'confidential_note'; },
                (p) => { (p.issue as Record<string, unknown>).confidential = true; },
            ];
            for (const mutate of variants) {
                expect((await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber, commentId: nextId(), mutate })).status).toBe(200);
            }
            expect(await commentsOfTask(taskId)).toEqual([]);
        });

        it('T-143/T-144 tombstones a note made internal and does not take the login from the editing actor', async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: gl.integrationId, goalId, issueNumber });
            const kept = nextId();
            const hidden = nextId();
            await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber, commentId: kept, login: 'author' });
            await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber, commentId: hidden });

            await deliver({ setup: gl, route: 'gitlab', action: 'edited', issueNumber, commentId: kept, body: 'v2', updatedAt: '2026-02-01 10:00:00 UTC', mutate: (p) => {
                p.user = { username: 'editor-actor', avatar_url: null };
            } });
            await deliver({ setup: gl, route: 'gitlab', action: 'edited', issueNumber, commentId: hidden, updatedAt: '2026-02-01 10:00:00 UTC', mutate: (p) => {
                (p.object_attributes as Record<string, unknown>).internal = true;
            } });
            const rows = await commentsOfTask(taskId);
            expect(rows.find((r) => r.provider_comment_id === String(kept))).toMatchObject({ external_login: 'author', body: '<p>v2</p>' });
            expect(rows.find((r) => r.provider_comment_id === String(hidden))?.deleted_at).not.toBeNull();
        });

        it('T-146 reads GitLab timestamps with an offset as the right UTC instant', async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: gl.integrationId, goalId, issueNumber });
            await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber, commentId: nextId(), createdAt: '2026-01-01 10:00:00 UTC' });
            await deliver({ setup: gl, route: 'gitlab', action: 'created', issueNumber, commentId: nextId(), createdAt: '2026-01-01T10:00:00.000+03:00' });
            const rows = await commentsOfTask(taskId);
            expect(await utc(rows[0].id, 'created_at')).toBe('2026-01-01T10:00:00');
            expect(await utc(rows[1].id, 'created_at')).toBe('2026-01-01T07:00:00');
        });
    });

    describe('size and malformed input', () => {
        let gh: Setup;
        beforeAll(async () => {
            gh = await setupFor(CASES[0]);
        });

        it('T-147 accepts a signed delivery of about 900 kB and stores the comment cut', async () => {
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 1 });
            const response = await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 1, commentId: 950, body: '<'.repeat(65_536), mutate: (p) => {
                (p.issue as Record<string, unknown>).body = '&'.repeat(65_536) + 'x'.repeat(600_000);
            } });
            expect(response.status).toBe(200);
            const rows = await commentsOfTask(taskId);
            expect(rows).toHaveLength(1);
            expect(rows[0].provider_truncated).toBe(true);
        });

        it('T-148 refuses a delivery above 1 MB and a 200 kB comment body as before', async () => {
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: 2 });
            const filler = 'y'.repeat(1024 * 1024);
            const response = await deliver({ setup: gh, route: 'github', action: 'created', issueNumber: 2, commentId: 951, body: filler });
            expect(response.status).toBe(413);
            expect(await commentsOfTask(taskId)).toEqual([]);

            const big = await api.post(`/module/comments/task/${taskId}`, { body: `<p>${'z'.repeat(200 * 1024)}</p>` }, { ...fx.owner, maxBodyLength: Infinity });
            expect(big.status).toBe(413);
        });

        it.each<[string, (p: Record<string, unknown>) => void]>([
            ['no comment', (p) => { delete p.comment; }],
            ['no id', (p) => { delete (p.comment as Record<string, unknown>).id; }],
            ['a null id', (p) => { (p.comment as Record<string, unknown>).id = null; }],
            ['a text id', (p) => { (p.comment as Record<string, unknown>).id = 'abc'; }],
            ['a negative id', (p) => { (p.comment as Record<string, unknown>).id = -1; }],
            ['a zero id', (p) => { (p.comment as Record<string, unknown>).id = 0; }],
            ['a fractional id', (p) => { (p.comment as Record<string, unknown>).id = 1.5; }],
            ['a 70-digit id', (p) => { (p.comment as Record<string, unknown>).id = '9'.repeat(70); }],
            ['a null body', (p) => { (p.comment as Record<string, unknown>).body = null; }],
            ['a number body', (p) => { (p.comment as Record<string, unknown>).body = 5; }],
            ['an object body', (p) => { (p.comment as Record<string, unknown>).body = { a: 1 }; }],
            ['a text issue number', (p) => { (p.issue as Record<string, unknown>).number = 'one'; }],
            ['no issue number', (p) => { delete (p.issue as Record<string, unknown>).number; }],
            ['a negative issue number', (p) => { (p.issue as Record<string, unknown>).number = -3; }],
            ['bad dates', (p) => { (p.comment as Record<string, unknown>).created_at = 'yesterday'; (p.comment as Record<string, unknown>).updated_at = 'never'; }],
            ['no user', (p) => { delete (p.comment as Record<string, unknown>).user; }],
            ['no action', (p) => { delete p.action; }],
        ])('T-149 answers 200 and imports nothing for a signed payload with %s', async (_name, mutate) => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber });
            const response = await deliver({ setup: gh, route: 'github', action: 'created', issueNumber, commentId: nextId(), mutate });
            expect(response.status).toBe(200);
            expect(await commentsOfTask(taskId)).toEqual([]);
        });

        it('T-149 refuses a signed top-level array with 400 and writes nothing, and never answers 500 for text/plain', async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber });
            const before = await Database.getInstance().query('SELECT * FROM tasks.integrations WHERE id = $1', [gh.integrationId]);
            const arrayBody = [1, 2, 3];
            expect((await postWebhook({ api, route: 'github', body: arrayBody, headers: webhookHeaders({ route: 'github', body: arrayBody, secret: SECRET }) })).status).toBe(400);
            expect(await commentsOfTask(taskId)).toEqual([]);
            expect((await Database.getInstance().query('SELECT * FROM tasks.integrations WHERE id = $1', [gh.integrationId])).rows).toEqual(before.rows);
            const text = await api.post('/module/integrations/webhook/github', 'plain', { headers: { 'Content-Type': 'text/plain', ...webhookHeaders({ route: 'github', body: 'plain', secret: SECRET }) } });
            expect(text.status).toBeLessThan(500);
        });

        it('T-152 stops creating at 2000 imported comments per task, logs ids only and still applies edits and deletes', async () => {
            const issueNumber = nextIssue();
            const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber });
            await Database.getInstance().query(
                `INSERT INTO tv_comments.comments (task_id, body, origin, provider, provider_comment_id, external_login)
                 SELECT $1, '<p>seed</p>', 'provider', 'github', (10000000 + g)::text, 'seed' FROM generate_series(1, 1999) AS g`,
                [taskId],
            );
            const logged: unknown[][] = [];
            const spies = (['warn', 'info', 'error', 'debug'] as const).map((level) =>
                vi.spyOn($logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); }) as never),
            );
            try {
                await deliver({ setup: gh, route: 'github', action: 'created', issueNumber, commentId: 20000001, body: 'secret-over-cap-1', login: 'cap-login' });
                await deliver({ setup: gh, route: 'github', action: 'created', issueNumber, commentId: 20000002, body: 'secret-over-cap-2', login: 'cap-login' });
            } finally {
                for (const spy of spies) spy.mockRestore();
            }
            expect(await commentsOfTask(taskId)).toHaveLength(2000);
            const text = JSON.stringify(logged);
            expect(text).not.toContain('secret-over-cap');
            expect(text).not.toContain('cap-login');

            await deliver({ setup: gh, route: 'github', action: 'edited', issueNumber, commentId: 10000001, body: 'edited', updatedAt: '2030-01-01T00:00:00Z' });
            await deliver({ setup: gh, route: 'github', action: 'deleted', issueNumber, commentId: 10000002 });
            const rows = await commentsOfTask(taskId);
            expect(rows.find((r) => r.provider_comment_id === '10000001')?.body).toBe('<p>edited</p>');
            expect(rows.find((r) => r.provider_comment_id === '10000002')?.deleted_at).not.toBeNull();
        }, 20000);

        it('T-153 answers 500 when applying fails, without an unhandled rejection, and keeps serving', async () => {
            const { CommentsImportManager } = await import('../../comments/CommentsImportManager');
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);
            const spy = vi.spyOn(CommentsImportManager.prototype, 'applyBatch').mockRejectedValue(new Error('db down'));
            try {
                const taskId = await linkIssue({ integrationId: gh.integrationId, goalId, issueNumber: nextIssue() });
                const issueNumber = (await Database.getInstance().query<{ issue_number: number }>('SELECT issue_number FROM tasks.integration_task_map WHERE task_id = $1', [taskId])).rows[0].issue_number;
                const response = await deliver({ setup: gh, route: 'github', action: 'created', issueNumber, commentId: nextId() });
                expect(response.status).toBe(500);
            } finally {
                spy.mockRestore();
            }
            await settle(200);
            process.off('unhandledRejection', unhandled);
            expect(unhandled).not.toHaveBeenCalled();
            expect((await api.get('/module/comments/config', fx.owner)).status).toBe(200);
        });
    });
});
