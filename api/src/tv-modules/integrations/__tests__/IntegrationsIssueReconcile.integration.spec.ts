import axios, { type AxiosInstance } from 'axios';
import { generateKeyPairSync } from 'crypto';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { $logger } from '../../../modules/logget';
import { Database } from '../../../modules/db';
import { forgetGitHubAppInstallationTokens } from '../providers/github-app.provider';
import {
    CommentSpecFixtures,
    PROVIDER_API,
    apiComment,
    captureBroadcasts,
    commentApiPath,
    commentLink,
    commentRow,
    commentWebhookPayload,
    commentsOfTask,
    insertImportedComment,
    insertIntegration,
    insertSentComment,
    issueCommentsPath,
    linkIssue,
    listPageQuery,
    markerFor,
    nockListing,
    postWebhook,
    reconcileIssue,
    rowCounts,
    settle,
    spyOutboundEnqueue,
    syncedBroadcasts,
    webhookHeaders,
    type CapturedBroadcast,
    type CommentProviderName,
} from './support';

const { sendAsync } = vi.hoisted(() => ({ sendAsync: vi.fn().mockResolvedValue(true) }));
vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync })),
}));

const port = 1865;
const api: AxiosInstance = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true, httpAgent: new http.Agent({ keepAlive: false }), timeout: 8000 });
const stamp = Date.now();
const SECRET = 'reconcile-webhook-secret';
const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

type ProviderCase = { key: 'gh' | 'app' | 'gl' | 'gt'; provider: CommentProviderName };
type Linked = { integrationId: number; taskId: number; repo: string; projectId: string; installationId?: string; repoId?: string };
type LinkedArgs = { c: ProviderCase; issueNumber?: number; goal?: number };

const CASES: ProviderCase[] = [
    { key: 'gh', provider: 'github' },
    { key: 'app', provider: 'github' },
    { key: 'gl', provider: 'gitlab' },
    { key: 'gt', provider: 'gitea' },
];
const GH = CASES[0];

const fx = new CommentSpecFixtures({ api, label: 'reconcile' });
let server: http.Server;
let goalId = 0;
let broadcasts: CapturedBroadcast[];
let seq = 0;

async function linked(args: LinkedArgs): Promise<Linked> {
    const n = ++seq;
    const repo = `rec-${args.c.key}/repo-${stamp}-${n}`;
    const projectId = String(600_000_000 + n);
    const goal = args.goal ?? goalId;
    let integrationId: number;
    let installationId: string | undefined;
    let repoId: string | undefined;
    if (args.c.key === 'app') {
        installationId = `7${stamp % 1_000_000}${n}`;
        repoId = `5${stamp % 1_000_000}${n}`;
        integrationId = await insertIntegration({ provider: 'github', projectId: goal, repoFullName: repo, repoExternalId: repoId, authType: 'github_app', installationId });
    } else {
        integrationId = await insertIntegration({
            provider: args.c.provider, projectId: goal, repoFullName: repo, repoExternalId: args.c.provider === 'gitlab' ? projectId : null,
            accessToken: 'tok', webhookSecret: SECRET,
        });
    }
    const taskId = await linkIssue({ integrationId, goalId: goal, issueNumber: args.issueNumber ?? 1 });
    return { integrationId, taskId, repo, projectId, installationId, repoId };
}

const issue = (l: Linked, c: ProviderCase, issueNumber = 1) => ({ provider: c.provider, repo: l.repo, projectId: l.projectId, issueNumber });
const comment = (c: ProviderCase, id: number | string, extra: Partial<Parameters<typeof apiComment>[0]> = {}) => apiComment({ provider: c.provider, id, body: `body ${id}`, ...extra });
const confirm = (l: Linked, c: ProviderCase, commentId: number | string) =>
    nock(PROVIDER_API[c.provider]).get(commentApiPath({ ...issue(l, c), commentId }));
const live = async (taskId: number) => (await commentsOfTask(taskId)).filter((row) => row.deleted_at === null);
const appToken = () =>
    nock(PROVIDER_API.github).post(/\/app\/installations\/\d+\/access_tokens/).optionally().reply(201, { token: 'ghs-test', expires_at: new Date(Date.now() + 3_600_000).toISOString() });

describe('Per-issue comment reconcile', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        Object.assign(process.env, {
            GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
            GITHUB_APP_CLIENT_SECRET: 'app-secret',
            GITHUB_APP_SLUG: 'taskview-test',
            GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
            GITHUB_APP_WEBHOOK_SECRET: 'reconcile-app-secret',
            GITHUB_APP_CALLBACK_URL: `http://localhost:${port}/module/integrations/oauth/github/callback`,
        });
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        broadcasts = captureBroadcasts();
        await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('reconcile');
    }, 60000);

    beforeEach(() => {
        forgetGitHubAppInstallationTokens();
        appToken();
        sendAsync.mockClear();
    });

    afterEach(() => {
        const pending = nock.pendingMocks();
        nock.cleanAll();
        vi.useRealTimers();
        expect(pending).toEqual([]);
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe.each(CASES)('$key', (c) => {
        it(`T-170.${c.key} imports the issue comments in provider order with author, time and link`, async () => {
            const l = await linked({ c });
            const items = [comment(c, 10, { createdAt: '2026-01-01T01:00:00Z', login: 'first' }), comment(c, 11, { createdAt: '2026-01-01T03:00:00Z' })];
            if (c.provider === 'gitlab') items.push(comment(c, 12, { system: true }), comment(c, 13, { internal: true }));
            nockListing({ ...issue(l, c), pages: c.provider === 'gitea' ? [items] : [items] });

            const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(result).toMatchObject({ imported: 2, updated: 0, deleted: 0 });
            const rows = await commentsOfTask(l.taskId);
            expect(rows.map((r) => r.provider_comment_id)).toEqual(['10', '11']);
            expect(rows[0]).toMatchObject({
                origin: 'provider', provider: c.provider, external_login: 'first', author_id: null,
                external_url: commentLink({ ...issue(l, c), commentId: 10 }),
            });
            expect(rows[0].external_avatar_url).not.toBeNull();
        });

        it(`T-172/T-173.${c.key} adds nothing on a repeat and applies only newer edits`, async () => {
            const l = await linked({ c });
            nockListing({ ...issue(l, c), pages: [[comment(c, 20, { updatedAt: '2026-01-01T10:00:00Z' })]] });
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            const [first] = await commentsOfTask(l.taskId);

            nockListing({ ...issue(l, c), pages: [[comment(c, 20, { updatedAt: '2026-01-01T10:00:00Z' })]] });
            expect(await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).toMatchObject({ imported: 0, updated: 0 });
            expect(await commentsOfTask(l.taskId)).toEqual([first]);

            nockListing({ ...issue(l, c), pages: [[comment(c, 20, { body: 'newer', updatedAt: '2026-01-02T10:00:00Z' })]] });
            expect(await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).toMatchObject({ updated: 1 });
            const edited = await commentRow(first.id);
            expect(edited.body).toBe('<p>newer</p>');
            expect(edited.edited_at).not.toBeNull();

            nockListing({ ...issue(l, c), pages: [[comment(c, 20, { body: 'older', updatedAt: '2025-01-01T10:00:00Z' })]] });
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect((await commentRow(first.id)).body).toBe('<p>newer</p>');
        });

        it(`T-175/T-177.${c.key} removes a comment missing from a complete listing only after a direct check says it is gone`, async () => {
            const l = await linked({ c });
            nockListing({ ...issue(l, c), pages: [[comment(c, 30), comment(c, 31), comment(c, 32)]] });
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });

            nockListing({ ...issue(l, c), pages: [[comment(c, 30)]] });
            confirm(l, c, 31).reply(404);
            confirm(l, c, 32).reply(200, comment(c, 32));
            const sent = broadcasts.length;
            const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(result.deleted).toBe(1);
            expect((await live(l.taskId)).map((r) => r.provider_comment_id)).toEqual(['30', '32']);
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: l.taskId })).toHaveLength(1));

            nockListing({ ...issue(l, c), pages: [[comment(c, 30)]] });
            confirm(l, c, 32).reply(410);
            expect((await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).deleted).toBe(1);
        });

        it(`T-178.${c.key} keeps a comment whose check answers 502 and reports a partial run`, async () => {
            const l = await linked({ c });
            await insertImportedComment({ taskId: l.taskId, provider: c.provider, providerCommentId: '40' });
            nockListing({ ...issue(l, c), pages: [[]] });
            confirm(l, c, 40).reply(502);
            const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(result).toMatchObject({ status: 'partial', reason: 'provider_error', deleted: 0 });
            expect(await live(l.taskId)).toHaveLength(1);
        });

        it(`T-182.${c.key} skips a comment TaskView posted, whatever the provider now says`, async () => {
            const l = await linked({ c });
            const sentId = await insertSentComment({ taskId: l.taskId, integrationId: l.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: '555', body: '<p>ours</p>' });
            nockListing({ ...issue(l, c), pages: [[comment(c, 555, { body: 'changed there', updatedAt: '2030-01-01T00:00:00Z' })]] });
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(await commentsOfTask(l.taskId)).toHaveLength(1);
            expect(await commentRow(sentId)).toMatchObject({ body: '<p>ours</p>', outbound_status: 'posted' });
        });

        it(`T-183/T-184.${c.key} adopts a pending comment by its marker and imports a forged one`, async () => {
            const l = await linked({ c });
            const sentId = await insertSentComment({ taskId: l.taskId, integrationId: l.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'pending', attemptedSecondsAgo: 0, attemptVersion: 0 });
            const marker = await markerFor({ taskId: l.taskId, commentId: sentId });
            const forged = marker.replace(/:([0-9a-f])([0-9a-f]{23}) -->$/, (_m, first: string, rest: string) => `:${first === 'a' ? 'b' : 'a'}${rest} -->`);
            nockListing({ ...issue(l, c), pages: [[comment(c, 777, { body: `**x** via TaskView\n\nHi\n\n${marker}` }), comment(c, 778, { body: `outside\n\n${forged}` })]] });

            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(await commentRow(sentId)).toMatchObject({ provider_comment_id: '777', outbound_status: 'posted', outbound_posted_version: 0 });
            const rows = await commentsOfTask(l.taskId);
            expect(rows).toHaveLength(2);
            expect(rows.find((r) => r.provider_comment_id === '778')?.origin).toBe('provider');
        });

        it(`T-185.${c.key} marks a posted comment missing from the listing deleted on the provider after a 404, and keeps it after a 200`, async () => {
            const l = await linked({ c });
            const gone = await insertSentComment({ taskId: l.taskId, integrationId: l.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: '560', body: '<p>kept body</p>' });
            const there = await insertSentComment({ taskId: l.taskId, integrationId: l.integrationId, authorId: fx.ownerId, provider: c.provider, status: 'posted', providerCommentId: '561' });
            nockListing({ ...issue(l, c), pages: [[]] });
            confirm(l, c, 560).reply(404);
            confirm(l, c, 561).reply(200, comment(c, 561));
            const sent = broadcasts.length;
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            expect(await commentRow(gone)).toMatchObject({ outbound_status: 'deleted_remote', body: '<p>kept body</p>', deleted_at: null });
            expect((await commentRow(there)).outbound_status).toBe('posted');
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: l.taskId })).toHaveLength(1));
        });

        it(`T-174.${c.key} never duplicates between a webhook and a reconcile, in either order`, async () => {
            const l = await linked({ c });
            const route = c.key === 'app' ? 'github-app' : c.provider;
            const body = commentWebhookPayload({
                route, action: 'created', repo: l.repo, repoId: l.repoId, installationId: l.installationId, projectId: l.projectId,
                issueNumber: 1, commentId: 50, body: 'body 50',
            });
            const secret = c.key === 'app' ? 'reconcile-app-secret' : SECRET;
            expect((await postWebhook({ api, route, body, headers: webhookHeaders({ route, body, secret }) })).status).toBe(200);
            nockListing({ ...issue(l, c), pages: [[comment(c, 50), comment(c, 51)]] });
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            const second = commentWebhookPayload({
                route, action: 'created', repo: l.repo, repoId: l.repoId, installationId: l.installationId, projectId: l.projectId,
                issueNumber: 1, commentId: 51, body: 'body 51',
            });
            expect((await postWebhook({ api, route, body: second, headers: webhookHeaders({ route, body: second, secret }) })).status).toBe(200);
            expect((await commentsOfTask(l.taskId)).map((r) => r.provider_comment_id).sort()).toEqual(['50', '51']);
        });
    });

    it('T-171 inserts out-of-order listings by creation time, then by id', async () => {
        const l = await linked({ c: GH });
        nockListing({ ...issue(l, GH), pages: [[
            comment(GH, 11, { createdAt: '2026-01-01T03:00:00Z' }),
            comment(GH, 20, { createdAt: '2026-01-01T02:00:00Z' }),
            comment(GH, 19, { createdAt: '2026-01-01T02:00:00Z' }),
            comment(GH, 10, { createdAt: '2026-01-01T01:00:00Z' }),
        ]] });
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect((await commentsOfTask(l.taskId)).map((r) => r.provider_comment_id)).toEqual(['10', '19', '20', '11']);
    });

    it('T-176 tombstones a GitLab note that the check shows as system or internal', async () => {
        const gl = CASES[2];
        const l = await linked({ c: gl });
        await insertImportedComment({ taskId: l.taskId, provider: 'gitlab', providerCommentId: '60' });
        await insertImportedComment({ taskId: l.taskId, provider: 'gitlab', providerCommentId: '61' });
        nockListing({ ...issue(l, gl), pages: [[]] });
        confirm(l, gl, 60).reply(200, comment(gl, 60, { system: true }));
        confirm(l, gl, 61).reply(200, comment(gl, 61, { internal: true }));
        expect((await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).deleted).toBe(2);
        expect(await live(l.taskId)).toEqual([]);
    });

    it('G-17 skips a confidential GitLab issue and leaves its imported notes alone', async () => {
        const gl = CASES[2];
        const l = await linked({ c: gl });
        const existing = await insertImportedComment({ taskId: l.taskId, provider: 'gitlab', providerCommentId: '62' });
        nock(PROVIDER_API.gitlab).get(`/projects/${l.projectId}/issues/1`).reply(200, { iid: 1, confidential: true });
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result.imported).toBe(0);
        expect((await commentRow(existing)).deleted_at).toBeNull();
    });

    it('T-179a makes no checks and no deletions when a page fails', async () => {
        const l = await linked({ c: GH });
        await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '70' });
        nock(PROVIDER_API.github)
            .get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).reply(200, Array.from({ length: 100 }, (_, i) => comment(GH, 1000 + i)))
            .get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 2)!).reply(502);
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result.deleted).toBe(0);
        expect(result.status).not.toBe('done');
        expect((await live(l.taskId)).some((r) => r.provider_comment_id === '70')).toBe(true);
    });

    it('T-179b stops at 30 pages and reports a partial run with too many comments', async () => {
        const l = await linked({ c: GH });
        await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '71' });
        const full = Array.from({ length: 100 }, (_, i) => comment(GH, 2000 + i));
        const scope = nock(PROVIDER_API.github);
        for (let page = 1; page <= 31; page++) scope.get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', page)!).reply(200, full);
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result).toMatchObject({ status: 'partial', reason: 'too_many_comments', deleted: 0 });
        expect(nock.pendingMocks()).toHaveLength(1);
        nock.cleanAll();
    });

    it('T-180 checks at most 20 missing comments per run', async () => {
        const l = await linked({ c: GH });
        for (let i = 0; i < 25; i++) await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: String(3000 + i) });
        nockListing({ ...issue(l, GH), pages: [[]] });
        for (let i = 0; i < 25; i++) confirm(l, GH, 3000 + i).reply(200, comment(GH, 3000 + i));
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(nock.pendingMocks()).toHaveLength(5);
        nock.cleanAll();
    });

    it('T-181/T-195 stops creating at 2000 per task, logs ids only and still applies edits', async () => {
        const l = await linked({ c: GH });
        await Database.getInstance().query(
            `INSERT INTO tv_comments.comments (task_id, body, origin, provider, provider_comment_id, external_login, provider_updated_at)
             SELECT $1, '<p>seed</p>', 'provider', 'github', (10000000 + g)::text, 'seed', '2026-01-01 00:00:00' FROM generate_series(1, 1999) AS g`,
            [l.taskId],
        );
        const logged: unknown[][] = [];
        const spies = (['warn', 'info', 'error', 'debug'] as const).map((level) => vi.spyOn($logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); }) as never));
        const seeded = Array.from({ length: 1999 }, (_, i) => comment(GH, 10000001 + i, { body: 'seed', updatedAt: '2026-01-01T00:00:00Z' }));
        seeded[0] = comment(GH, 10000001, { body: 'edited at cap', updatedAt: '2026-02-01T00:00:00Z' });
        const fresh = [1, 2, 3].map((i) => comment(GH, 30000000 + i, { body: `secret-cap-${i}`, login: 'cap-login' }));
        const all = [...seeded, ...fresh];
        const pages = Array.from({ length: Math.ceil(all.length / 100) }, (_, p) => all.slice(p * 100, p * 100 + 100));
        nockListing({ ...issue(l, GH), pages: all.length % 100 === 0 ? [...pages, []] : pages });
        let result;
        try {
            result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
        expect(result).toMatchObject({ status: 'partial', reason: 'too_many_comments', imported: 1 });
        expect(await commentsOfTask(l.taskId)).toHaveLength(2000);
        expect((await commentsOfTask(l.taskId)).find((r) => r.provider_comment_id === '10000001')?.body).toBe('<p>edited at cap</p>');
        expect(JSON.stringify(logged)).not.toMatch(/secret-cap|cap-login|ghs-test|tok\b/);
    }, 30000);

    it('T-186 keeps the same rows after the integration is deleted and a new one adopts the tasks', async () => {
        const l = await linked({ c: GH });
        nockListing({ ...issue(l, GH), pages: [[comment(GH, 80), comment(GH, 81)]] });
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        const ids = (await commentsOfTask(l.taskId)).map((r) => r.id);

        await Database.getInstance().query('DELETE FROM tasks.integrations WHERE id = $1', [l.integrationId]);
        const second = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: l.repo, accessToken: 'tok' });
        await Database.getInstance().query('INSERT INTO tasks.integration_task_map (integration_id, task_id, issue_number, issue_state) VALUES ($1, $2, 1, $3)', [second, l.taskId, 'open']);
        nockListing({ ...issue(l, GH), pages: [[comment(GH, 80), comment(GH, 81)]] });
        expect((await reconcileIssue({ integrationId: second, taskId: l.taskId })).imported).toBe(0);
        expect((await commentsOfTask(l.taskId)).map((r) => r.id)).toEqual(ids);
    });

    it('T-187 keeps the same rows after the switch to the GitHub App and asks for the same token permissions', async () => {
        const l = await linked({ c: GH });
        nockListing({ ...issue(l, GH), pages: [[comment(GH, 90)]] });
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        const repoId = `4${stamp % 1_000_000}`;
        await Database.getInstance().query(
            `UPDATE tasks.integrations SET auth_type = 'github_app', installation_id = $1, repo_external_id = $2, access_token_encrypted = NULL WHERE id = $3`,
            [`3${stamp % 1_000_000}`, repoId, l.integrationId],
        );
        nock.cleanAll();
        forgetGitHubAppInstallationTokens();
        nock(PROVIDER_API.github)
            .post(`/app/installations/3${stamp % 1_000_000}/access_tokens`, (body) => {
                expect(body).toEqual({ repository_ids: [Number(repoId)], permissions: { issues: 'write', metadata: 'read' } });
                return true;
            })
            .reply(201, { token: 'ghs-switched', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
        nock(PROVIDER_API.github).get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).matchHeader('authorization', /ghs-switched/).reply(200, [comment(GH, 90), comment(GH, 91)]);
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        const rows = await commentsOfTask(l.taskId);
        expect(rows.map((r) => [r.provider, r.provider_comment_id])).toEqual([['github', '90'], ['github', '91']]);
    });

    it('T-188 never follows a Link header', async () => {
        const l = await linked({ c: GH });
        const evil = nock('https://evil.example').get(/.*/).reply(200, []);
        nock(PROVIDER_API.github)
            .get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!)
            .reply(200, Array.from({ length: 100 }, (_, i) => comment(GH, 4000 + i)), { Link: '<https://evil.example/repos/o/r/issues/1/comments?page=2>; rel="next"' })
            .get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 2)!).reply(200, []);
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(evil.isDone()).toBe(false);
        nock.cleanAll();
    });

    it('T-189 skips ids that are not plain numbers and never puts them in a URL', async () => {
        const l = await linked({ c: GH });
        nockListing({ ...issue(l, GH), pages: [[comment(GH, '12/../../x'), comment(GH, 'abc'), comment(GH, 4100)]] });
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect((await commentsOfTask(l.taskId)).map((r) => r.provider_comment_id)).toEqual(['4100']);
    });

    it('B15 drops the batch when the task moves to another project while its comments are being fetched', async () => {
        const l = await linked({ c: GH });
        const elsewhere = await fx.createGoal('reconcile-moved');
        nock(PROVIDER_API.github).get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).reply(async () => {
            await Database.getInstance().query('UPDATE tasks.tasks SET goal_id = $1 WHERE id = $2', [elsewhere, l.taskId]);
            return [200, [comment(GH, 990), comment(GH, 991)]];
        });
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result.imported).toBe(0);
        expect(await commentsOfTask(l.taskId)).toEqual([]);
    });

    it('B15 drops the batch when the link is removed while the comments are being fetched', async () => {
        const l = await linked({ c: GH });
        nock(PROVIDER_API.github).get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).reply(async () => {
            await Database.getInstance().query('DELETE FROM tasks.integration_task_map WHERE task_id = $1', [l.taskId]);
            return [200, [comment(GH, 992)]];
        });
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result.imported).toBe(0);
        expect(await commentsOfTask(l.taskId)).toEqual([]);
    });

    it('T-190 pages exactly as far as needed', async () => {
        const empty = await linked({ c: GH });
        nockListing({ ...issue(empty, GH), pages: [[]] });
        const sent = broadcasts.length;
        await reconcileIssue({ integrationId: empty.integrationId, taskId: empty.taskId });
        await settle(200);
        expect(await commentsOfTask(empty.taskId)).toEqual([]);
        expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: empty.taskId })).toEqual([]);

        const exact = await linked({ c: GH });
        nockListing({ ...issue(exact, GH), pages: [Array.from({ length: 100 }, (_, i) => comment(GH, 5000 + i)), []] });
        expect((await reconcileIssue({ integrationId: exact.integrationId, taskId: exact.taskId })).imported).toBe(100);

        const short = await linked({ c: GH });
        nockListing({ ...issue(short, GH), pages: [Array.from({ length: 99 }, (_, i) => comment(GH, 6000 + i))] });
        expect((await reconcileIssue({ integrationId: short.integrationId, taskId: short.taskId })).imported).toBe(99);

        const gt = CASES[3];
        const gitea = await linked({ c: gt });
        nockListing({ ...issue(gitea, gt), pages: [Array.from({ length: 150 }, (_, i) => comment(gt, 7000 + i))] });
        expect((await reconcileIssue({ integrationId: gitea.integrationId, taskId: gitea.taskId })).imported).toBe(150);
    }, 20000);

    it('T-191/T-192 notifies nobody and sends one sync event, with ids up to 20 roots', async () => {
        const many = await linked({ c: GH });
        await api.put(`/module/comments/task/${many.taskId}/state`, { following: true }, fx.owner);
        const items = Array.from({ length: 150 }, (_, i) => comment(GH, 8000 + i, { body: `@${fx.ownerLogin} hi` }));
        nockListing({ ...issue(many, GH), pages: [items.slice(0, 100), items.slice(100)] });
        const sent = broadcasts.length;
        await reconcileIssue({ integrationId: many.integrationId, taskId: many.taskId });
        await settle();
        const ids = (await commentsOfTask(many.taskId)).map((r) => r.id);
        expect(await rowCounts({ taskId: many.taskId, commentIds: ids })).toMatchObject({ mentions: 0, notifications: 0 });
        expect(sendAsync).not.toHaveBeenCalled();
        const synced = syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: many.taskId });
        expect(synced).toHaveLength(1);
        expect(synced[0].data.rootIds).toBeNull();

        const rootIdsFor = async (count: number) => {
            const l = await linked({ c: GH });
            nockListing({ ...issue(l, GH), pages: [Array.from({ length: count }, (_, i) => comment(GH, 9000 + i))] });
            const before = broadcasts.length;
            await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(before), taskId: l.taskId })).toHaveLength(1));
            return syncedBroadcasts({ captured: broadcasts.slice(before), taskId: l.taskId })[0].data.rootIds;
        };
        expect(await rootIdsFor(20)).toHaveLength(20);
        expect(await rootIdsFor(21)).toBeNull();
    });

    it('T-193 lists per issue only, never repository-wide', async () => {
        const l = await linked({ c: GH });
        const repoWide = nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues/comments`).query(true).reply(200, []);
        nockListing({ ...issue(l, GH), pages: [[]] });
        await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(repoWide.isDone()).toBe(false);
        nock.cleanAll();
    });

    it.each<[string, number, Record<string, string>, string, string]>([
        ['401', 401, {}, 'failed', 'no_access'],
        ['403 without limit headers', 403, {}, 'failed', 'no_access'],
        ['404', 404, {}, 'failed', 'no_access'],
        ['429', 429, { 'retry-after': '60' }, 'partial', 'rate_limited'],
        ['403 with no remaining requests', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60) }, 'partial', 'rate_limited'],
    ])('T-194 reports %s on the listing and deletes nothing', async (_name, status, headers, expectedStatus, reason) => {
        const l = await linked({ c: GH });
        await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '99' });
        nock(PROVIDER_API.github).get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).reply(status, { message: 'SECRET-RESPONSE-TEXT' }, headers);
        const result = await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId });
        expect(result).toMatchObject({ status: expectedStatus, reason, deleted: 0 });
        expect(await live(l.taskId)).toHaveLength(1);
    });

    it('T-194 reports a network error as a provider error', async () => {
        const l = await linked({ c: GH });
        nock(PROVIDER_API.github).get(issueCommentsPath(issue(l, GH))).query(listPageQuery('github', 1)!).replyWithError({ code: 'ECONNRESET' });
        expect(await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).toMatchObject({ status: 'failed', reason: 'provider_error', deleted: 0 });
    });

    it('reports how many requests it made', async () => {
        const l = await linked({ c: GH });
        await insertImportedComment({ taskId: l.taskId, provider: 'github', providerCommentId: '98' });
        nockListing({ ...issue(l, GH), pages: [Array.from({ length: 100 }, (_, i) => comment(GH, 9500 + i)), []] });
        confirm(l, GH, 98).reply(404);
        expect((await reconcileIssue({ integrationId: l.integrationId, taskId: l.taskId })).requests).toBe(3);
    });
});
