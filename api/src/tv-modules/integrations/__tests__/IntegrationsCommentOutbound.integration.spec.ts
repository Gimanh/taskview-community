import axios, { type AxiosInstance } from 'axios';
import { generateKeyPairSync } from 'crypto';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { $logger } from '../../../modules/logget';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import { CommentOutboundMarker } from '../../comments/CommentOutboundMarker';
import type { CommentDto } from '../../comments/types';
import { forgetGitHubAppInstallationTokens } from '../providers/github-app.provider';
import {
    CommentSpecFixtures,
    PROVIDER_API,
    clearExternalActions,
    apiComment,
    captureBroadcasts,
    commentApiPath,
    commentLink,
    commentRow,
    commentWebhookPayload,
    commentsOfTask,
    insertImportedComment,
    insertIntegration,
    integrationColumns,
    issueCommentsPath,
    linkIssue,
    nockListing,
    outboundEnqueueCalls,
    postWebhook,
    runOutbound,
    setColumns,
    spyOutboundEnqueue,
    syncedBroadcasts,
    webhookHeaders,
    type CapturedBroadcast,
    type CommentProviderName,
    type SpecAuth,
} from './support';

const { sendAsync } = vi.hoisted(() => ({ sendAsync: vi.fn().mockResolvedValue(true) }));
vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync })),
}));

const port = 1868;
const api: AxiosInstance = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true, httpAgent: new http.Agent({ keepAlive: false }), timeout: 10000 });
const stamp = Date.now();
const SECRET = 'outbound-webhook-secret';
const EMAIL = /[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}/i;
const OUTBOUND_ERRORS = ['no_access', 'rate_limited', 'not_found', 'too_long', 'sending_off', 'not_linked', 'provider_error', 'queue_error'];
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL, INTEGRATIONS_CAN_VIEW, INTEGRATIONS_CAN_MANAGE } = GoalPermissions;
const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

type ProviderCase = { key: 'gh' | 'app' | 'gl' | 'gt'; provider: CommentProviderName; auth: RegExp };
type Linked = { integrationId: number; taskId: number; repo: string; projectId: string; c: ProviderCase; installationId?: string; repoId?: string };
type LinkedArgs = { c?: ProviderCase; values?: Record<string, unknown> };
type Wrapped<T> = { response: T };
type Recorded = { body: string };

const CASES: ProviderCase[] = [
    { key: 'gh', provider: 'github', auth: /^(Bearer|token) tok$/ },
    { key: 'app', provider: 'github', auth: /ghs-out/ },
    { key: 'gl', provider: 'gitlab', auth: /^Bearer tok$/ },
    { key: 'gt', provider: 'gitea', auth: /^(Bearer|token) tok$/ },
];
const GH = CASES[0];

const fx = new CommentSpecFixtures({ api, label: 'cout' });
let server: http.Server;
let goalId = 0;
let otherGoalId = 0;
let broadcasts: CapturedBroadcast[];
let enqueueSpy: Awaited<ReturnType<typeof spyOutboundEnqueue>>;
let seq = 0;

async function linked(args: LinkedArgs = {}): Promise<Linked> {
    const c = args.c ?? GH;
    const n = ++seq;
    const repo = `cout-${c.key}/repo-${stamp}-${n}`;
    const projectId = String(300_000_000 + n);
    let integrationId: number;
    let installationId: string | undefined;
    let repoId: string | undefined;
    if (c.key === 'app') {
        installationId = `7${stamp % 1_000_000}${n}`;
        repoId = `5${stamp % 1_000_000}${n}`;
        integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: repo, repoExternalId: repoId, authType: 'github_app', installationId });
    } else {
        integrationId = await insertIntegration({
            provider: c.provider, projectId: goalId, repoFullName: repo, repoExternalId: c.provider === 'gitlab' ? projectId : null, accessToken: 'tok', webhookSecret: SECRET,
        });
    }
    await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comment_events: 'subscribed', comments_outbound_enabled: true, ...(args.values ?? {}) } });
    const taskId = await linkIssue({ integrationId, goalId, issueNumber: 1 });
    return { integrationId, taskId, repo, projectId, c, installationId, repoId };
}

const issueArgs = (l: Linked) => ({ provider: l.c.provider, repo: l.repo, projectId: l.projectId, issueNumber: 1 });
const scope = (l: Linked) => nock(PROVIDER_API[l.c.provider]);
const postPath = (l: Linked) => issueCommentsPath(issueArgs(l));
const commentPath = (l: Linked, commentId: number | string) => commentApiPath({ ...issueArgs(l), commentId });
const editMethod = (l: Linked) => (l.c.provider === 'gitlab' ? 'put' : 'patch');
const created = (l: Linked, id = 555) => ({ id, html_url: 'https://evil.example/x', body: 'ignored' });

async function send(l: Linked, html = '<p>Hi <strong>there</strong></p>', auth: SpecAuth = fx.owner, extra: Record<string, unknown> = {}): Promise<number> {
    const response = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${l.taskId}`, { body: html, postExternal: true, ...extra }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

function expectPost(l: Linked, reply: (recorded: Recorded) => nock.ReplyFnResult | Promise<nock.ReplyFnResult>): Recorded[] {
    const recorded: Recorded[] = [];
    scope(l).post(postPath(l)).matchHeader('authorization', l.c.auth).reply(async (_uri, body) => {
        const entry = body as Recorded;
        recorded.push(entry);
        return reply(entry);
    });
    return recorded;
}

function expectSearch(l: Linked, items: unknown[], optional = false) {
    const interceptor = scope(l).get(postPath(l)).query((q) =>
        l.c.provider === 'gitlab' ? q.sort === 'desc' && q.order_by === 'created_at' : typeof q.since === 'string',
    );
    (optional ? interceptor.optionally() : interceptor).reply(200, items);
}

const lines = (text: string) => text.trimEnd().split('\n');
const dto = async (id: number) => (await api.get<Wrapped<CommentDto>>(`/module/comments/${id}`, fx.owner)).data.response;
const startAfters = () => outboundEnqueueCalls(enqueueSpy).map((call) => call.startAfter);

describe('Outbound comment delivery', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        Object.assign(process.env, {
            GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
            GITHUB_APP_CLIENT_SECRET: 'app-secret',
            GITHUB_APP_SLUG: 'taskview-test',
            GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
            GITHUB_APP_WEBHOOK_SECRET: 'cout-app-secret',
            GITHUB_APP_CALLBACK_URL: `http://localhost:${port}/module/integrations/oauth/github/callback`,
        });
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        broadcasts = captureBroadcasts();
        enqueueSpy = await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('cout');
        otherGoalId = await fx.createGoal('cout-other');
    }, 60000);

    beforeEach(() => {
        enqueueSpy.mockClear();
        sendAsync.mockClear();
        forgetGitHubAppInstallationTokens();
        nock(PROVIDER_API.github).post(/\/app\/installations\/\d+\/access_tokens/).optionally().reply(201, { token: 'ghs-out', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    });

    afterEach(() => {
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

    describe.each(CASES)('$key', (c) => {
        it(`T-260.${c.key} posts once with the integration credentials and stores what the provider created`, async () => {
            const l = await linked({ c });
            const id = await send(l);
            const recorded = expectPost(l, () => [201, created(l)]);
            const sent = broadcasts.length;

            await runOutbound(id);
            expect(recorded).toHaveLength(1);
            expect(Object.keys(recorded[0])).toEqual(['body']);
            const text = recorded[0].body;
            expect(lines(text)[0]).toBe(`**${fx.ownerLogin}** via TaskView`);
            expect(text).toContain('Hi **there**');
            expect(lines(text).at(-1)).toMatch(/^<!-- taskview:\d+:[0-9a-f]{24} -->$/);
            expect(CommentOutboundMarker.find({ body: text, taskId: l.taskId })).toBe(id);
            expect(CommentOutboundMarker.find({ body: text, taskId: l.taskId + 1 })).toBeNull();

            const row = await commentRow(id);
            expect(row).toMatchObject({
                provider_comment_id: '555', outbound_status: 'posted', outbound_posted_version: 0,
                external_url: commentLink({ ...issueArgs(l), commentId: 555 }),
            });
            expect(row.outbound_attempted_at).not.toBeNull();
            const lease = await Database.getInstance().query<{ free: boolean }>('SELECT (outbound_locked_until IS NULL OR outbound_locked_until < now()) AS free FROM tv_comments.comments WHERE id = $1', [id]);
            expect(lease.rows[0].free).toBe(true);
            expect((await dto(id)).outbound).toEqual({ provider: c.provider, status: 'posted', url: commentLink({ ...issueArgs(l), commentId: 555 }), error: null, deleteFollows: true });
            await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: l.taskId }).some((b) => (b.data.rootIds as number[] | null)?.includes(id))).toBe(true));
        });

        it(`T-272.${c.key} updates the copy on an edit with the same marker and no new comment`, async () => {
            const l = await linked({ c });
            const id = await send(l);
            expectPost(l, () => [201, created(l)]);
            await runOutbound(id);
            const marker = CommentOutboundMarker.build({ taskId: l.taskId, commentId: id });

            expect((await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner)).status).toBe(200);
            const edits: Recorded[] = [];
            scope(l)[editMethod(l)](commentPath(l, 555)).reply(200, (_uri, body) => {
                edits.push(body as Recorded);
                return { id: 555 };
            });
            await runOutbound(id);
            expect(edits).toHaveLength(1);
            expect(lines(edits[0].body)[0]).toBe(`**${fx.ownerLogin}** via TaskView`);
            expect(edits[0].body).toContain('v2');
            expect(lines(edits[0].body).at(-1)).toBe(marker);
            expect((await commentRow(id)).outbound_posted_version).toBe(1);
        });
    });

    it('T-261 publishes no e-mail address of the author or of anyone mentioned, also on edit', async () => {
        const l = await linked();
        const author = await fx.addMember({ label: 'mailposter', goalId, login: `poster${stamp}@corp.test`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
        const m1 = await fx.addMember({ label: 'm1', goalId, login: `m1${stamp}@corp.test`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
        const m2 = await fx.addMember({ label: 'm2', goalId, login: `mtwo${stamp}`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
        const mention = (id: number, label: string) => `<span data-type="mention" data-id="${id}" data-label="${label}" class="mention">@${label}</span>`;
        const id = await send(l, `<p>hi ${mention(m1.id, m1.email)} and ${mention(m2.id, m2.email)}</p>`, author.auth);

        const seen: string[] = [];
        scope(l).post(postPath(l)).reply(function (uri, body) {
            seen.push(uri, JSON.stringify(body), JSON.stringify(this.req.headers));
            return [201, created(l)];
        });
        await runOutbound(id);
        const all = seen.join('\n');
        for (const email of [author.email, m1.email, m2.email, author.login, m1.login]) expect(all).not.toContain(email);
        const body = JSON.parse(seen[1]).body as string;
        expect(body).toContain('A TaskView user');
        expect(body).toContain(`mtwo${stamp}`);
        expect(body).not.toContain(`@mtwo${stamp}`);
        expect(body.replace(/<!-- taskview:[^>]+ -->/, '')).not.toMatch(EMAIL);

        expect((await api.patch(`/module/comments/${id}`, { body: `<p>again ${mention(m1.id, m1.email)}</p>` }, author.auth)).status).toBe(200);
        const edits: string[] = [];
        scope(l).patch(commentPath(l, 555)).reply(200, (_uri, b) => {
            edits.push(JSON.stringify(b));
            return { id: 555 };
        });
        await runOutbound(id);
        expect(edits.join('')).not.toMatch(EMAIL);
    });

    it('T-262 states the number of attachments without names, links or uploads', async () => {
        const l = await linked();
        const upload = async (name: string) => {
            const form = new FormData();
            form.append('file', new Blob([`content ${name}`], { type: 'text/plain' }), name);
            const response = await api.post(`/module/files/goal/${goalId}`, form, fx.owner);
            expect(response.status).toBe(200);
            return response.data.response.id as string;
        };
        const fileIds = [await upload('owner@corp.test-report.txt'), await upload('secret-plan.txt')];
        const id = await send(l, '<p>files</p>', fx.owner, { fileIds });
        const recorded = expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        const text = recorded[0].body;
        expect(text).toContain('_2 attachments in TaskView_');
        for (const leak of ['owner@corp.test', 'secret-plan', '/module/files', 'localhost']) expect(text).not.toContain(leak);
    });

    it('T-263 quotes an imported or posted parent and only mentions a TaskView-only one', async () => {
        const l = await linked();
        const importedParent = await insertImportedComment({
            taskId: l.taskId, provider: 'github', providerCommentId: '901', login: 'octocat', url: 'https://github.com/o/r/issues/1#issuecomment-901', body: '<p>parent from github</p>',
        });
        const localParent = (await api.post(`/module/comments/task/${l.taskId}`, { body: '<p>local only text</p>' }, fx.owner)).data.response.id as number;
        const dave = await fx.addMember({ label: 'dave', goalId, login: `dave${stamp}@corp.test`, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
        const postedParent = await send(l, `<p>ask <span data-type="mention" data-id="${dave.id}" data-label="${dave.email}" class="mention">@${dave.email}</span></p>`);
        expectPost(l, () => [201, created(l, 902)]);
        await runOutbound(postedParent);

        const replies = [
            await send(l, '<p>r1</p>', fx.owner, { parentId: importedParent }),
            await send(l, '<p>r2</p>', fx.owner, { parentId: localParent }),
            await send(l, '<p>r3</p>', fx.owner, { parentId: postedParent }),
        ];
        const texts: string[] = [];
        for (const [index, replyId] of replies.entries()) {
            const recorded = expectPost(l, () => [201, created(l, 910 + index)]);
            await runOutbound(replyId);
            texts.push(recorded[0].body);
        }
        expect(texts[0]).toContain('Replying to [octocat](https://github.com/o/r/issues/1#issuecomment-901):');
        expect(texts[0]).toMatch(/^> parent from github/m);
        expect(texts[1]).toContain('Replying to a comment in TaskView');
        expect(texts[1]).not.toContain('local only text');
        expect(texts[2]).toContain(`Replying to [${fx.ownerLogin}](${commentLink({ ...issueArgs(l), commentId: 902 })}):`);
        expect(texts[2]).not.toContain(dave.email);
    });

    it('T-264 escapes GitLab quick actions on post and on edit', async () => {
        const l = await linked({ c: CASES[2] });
        const id = await send(l, '<p>/close</p><p>/assign @x</p>');
        const recorded = expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        const check = (text: string) => {
            expect(text).toMatch(/^\\\/close$/m);
            expect(text).toMatch(/^\\\/assign @x$/m);
            for (const line of lines(text)) expect(line.trimStart().startsWith('/'), line).toBe(false);
        };
        check(recorded[0].body);
        await api.patch(`/module/comments/${id}`, { body: '<p>/close</p><p>/assign @x</p><p>more</p>' }, fx.owner);
        const edits: Recorded[] = [];
        scope(l).put(commentPath(l, 555)).reply(200, (_u, b) => {
            edits.push(b as Recorded);
            return { id: 555 };
        });
        await runOutbound(id);
        check(edits[0].body);
    });

    describe.each(CASES.filter((c) => c.key !== 'app'))('unknown outcome on $key', (c) => {
        it(`T-265.${c.key} finds the comment created by a timed-out POST and never posts twice`, async () => {
            const l = await linked({ c });
            const id = await send(l);
            const recorded: Recorded[] = [];
            scope(l).post(postPath(l)).reply(async (_u, body) => {
                recorded.push(body as Recorded);
                throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
            });
            await runOutbound(id);
            const afterFirst = await commentRow(id);
            expect(afterFirst).toMatchObject({ outbound_status: 'pending', outbound_attempts: 1, provider_comment_id: null });
            expect(afterFirst.outbound_attempted_at).not.toBeNull();
            expect(startAfters().at(-1)).toBeGreaterThanOrEqual(30);

            expectSearch(l, [apiComment({ provider: c.provider, id: 556, body: recorded[0].body })]);
            await runOutbound(id);
            expect(await commentRow(id)).toMatchObject({ provider_comment_id: '556', outbound_status: 'posted' });
            expect(recorded).toHaveLength(1);
        });
    });

    it('T-266 posts once more when the search does not find the marker', async () => {
        const l = await linked();
        const id = await send(l);
        scope(l).post(postPath(l)).replyWithError({ code: 'ETIMEDOUT' });
        await runOutbound(id);
        expectSearch(l, [apiComment({ provider: 'github', id: 1, body: 'someone else' })]);
        const recorded = expectPost(l, () => [201, created(l, 557)]);
        await runOutbound(id);
        expect(recorded).toHaveLength(1);
        expect(await commentRow(id)).toMatchObject({ provider_comment_id: '557', outbound_status: 'posted' });
    });

    it('T-267 posts exactly once for two parallel runs', async () => {
        const l = await linked();
        const id = await send(l);
        enqueueSpy.mockClear();
        scope(l).post(postPath(l)).delay(300).reply(201, created(l));
        await Promise.all([runOutbound(id), runOutbound(id)]);
        expect((await commentRow(id)).outbound_status).toBe('posted');
        expect(outboundEnqueueCalls(enqueueSpy)).toEqual([expect.objectContaining({ commentId: id, startAfter: 30 })]);
    });

    it('T-268 copes with the webhook adopting the comment before the POST answer is stored', async () => {
        const l = await linked();
        const id = await send(l);
        scope(l).post(postPath(l)).reply(async (_u, body) => {
            const payload = commentWebhookPayload({ route: 'github', action: 'created', repo: l.repo, issueNumber: 1, commentId: 555, body: (body as Recorded).body });
            const delivered = await postWebhook({ api, route: 'github', body: payload, headers: webhookHeaders({ route: 'github', body: payload, secret: SECRET }) });
            expect(delivered.status).toBe(200);
            return [201, created(l)];
        });
        await runOutbound(id);
        const rows = await commentsOfTask(l.taskId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id, provider_comment_id: '555', outbound_status: 'posted', origin: 'taskview' });
    });

    describe('retryable failures', () => {
        it('T-269 backs off 30, 60, 120, 240 s and fails after the fifth 502 (G-15)', async () => {
            const l = await linked();
            const id = await send(l);
            enqueueSpy.mockClear();
            const attempt502 = async () => {
                expectSearch(l, [], true);
                scope(l).post(postPath(l)).reply(502, { message: 'bad gateway' });
                await runOutbound(id);
            };
            await attempt502();
            expect((await commentRow(id)).outbound_attempts).toBe(1);
            expect((await dto(id)).outbound?.status).toBe('sending');
            for (let attempt = 2; attempt <= 5; attempt++) {
                await attempt502();
                expect((await commentRow(id)).outbound_attempts).toBe(attempt);
            }
            expect(startAfters()).toEqual([30, 60, 120, 240]);
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'failed', outbound_error: 'provider_error' });
        });

        it('T-269 honours retry-after on a 429', async () => {
            const l = await linked();
            const id = await send(l);
            enqueueSpy.mockClear();
            scope(l).post(postPath(l)).reply(429, { message: 'slow down' }, { 'retry-after': '120' });
            await runOutbound(id);
            expect(startAfters()).toEqual([120]);
        });

        it('T-269 retries a 403 with no requests left and fails as rate limited after five', async () => {
            const l = await linked();
            const id = await send(l);
            for (let attempt = 1; attempt <= 5; attempt++) {
                expectSearch(l, [], true);
                scope(l).post(postPath(l)).reply(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) });
                await runOutbound(id);
            }
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'failed', outbound_error: 'rate_limited' });
        });

        it.each<[string, (s: nock.Interceptor) => nock.Scope]>([
            ['a secondary rate limit', (i) => i.reply(403, { message: 'You have exceeded a secondary rate limit. Please wait.' })],
            ['a network error', (i) => i.replyWithError({ code: 'ECONNRESET' })],
        ])('T-269 retries %s', async (_name, answer) => {
            const l = await linked();
            const id = await send(l);
            enqueueSpy.mockClear();
            answer(scope(l).post(postPath(l)));
            await runOutbound(id);
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'pending', outbound_attempts: 1 });
            expect(startAfters()).toHaveLength(1);
        });
    });

    it.each([
        [401, 'no_access'],
        [403, 'no_access'],
        [404, 'not_found'],
        [410, 'not_found'],
        [422, 'provider_error'],
    ])('T-270/T-281 fails at once on %i as %s and keeps the provider text out of logs and the database', async (status, code) => {
        const l = await linked();
        const id = await send(l);
        enqueueSpy.mockClear();
        const logged: unknown[][] = [];
        const spies = (['warn', 'info', 'error', 'debug'] as const).map((level) => vi.spyOn($logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); }) as never));
        scope(l).post(postPath(l)).reply(status, { message: 'SECRET-RESPONSE-TEXT' });
        if (status === 401) {
            expectSearch(l, [], true);
            scope(l).post(postPath(l)).reply(status, { message: 'SECRET-RESPONSE-TEXT' });
        }
        try {
            await runOutbound(id);
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
        const row = await commentRow(id);
        expect(row).toMatchObject({ outbound_status: 'failed', outbound_error: code });
        expect(OUTBOUND_ERRORS).toContain(row.outbound_error);
        expect(enqueueSpy).not.toHaveBeenCalled();
        expect(JSON.stringify(logged)).not.toContain('SECRET-RESPONSE-TEXT');
        expect(JSON.stringify(row)).not.toContain('SECRET-RESPONSE-TEXT');
    });

    it('T-271 posts once after an author retry of a failed delivery', async () => {
        const l = await linked();
        const id = await send(l);
        for (let attempt = 1; attempt <= 5; attempt++) {
            expectSearch(l, [], true);
            scope(l).post(postPath(l)).reply(502);
            await runOutbound(id);
        }
        expect((await commentRow(id)).outbound_status).toBe('failed');
        const retried = await api.post<Wrapped<CommentDto>>(`/module/comments/${id}/external/retry`, {}, fx.owner);
        expect(retried.data.response.outbound?.status).toBe('sending');
        expectSearch(l, [], true);
        const recorded = expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        expect(recorded).toHaveLength(1);
        expect((await commentRow(id)).outbound_status).toBe('posted');
    });

    it('T-272 sends one update for two edits made before the run', async () => {
        const l = await linked();
        const id = await send(l);
        expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
        await api.patch(`/module/comments/${id}`, { body: '<p>v3</p>' }, fx.owner);
        const edits: Recorded[] = [];
        scope(l).patch(commentPath(l, 555)).reply(200, (_u, b) => {
            edits.push(b as Recorded);
            return { id: 555 };
        });
        await runOutbound(id);
        expect(edits).toHaveLength(1);
        expect(edits[0].body).toContain('v3');
        expect((await commentRow(id)).outbound_posted_version).toBe(2);
    });

    it('T-273 posts the edited text when the edit came before the first post', async () => {
        const l = await linked();
        const id = await send(l);
        await api.patch(`/module/comments/${id}`, { body: '<p>v2 text</p>' }, fx.owner);
        const recorded = expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        expect(recorded).toHaveLength(1);
        expect(recorded[0].body).toContain('v2 text');
        expect((await commentRow(id)).outbound_posted_version).toBe(1);
    });

    it('T-274 still sends an edit made while the POST was in flight and the webhook adopted it (G-3)', async () => {
        const l = await linked();
        const id = await send(l, '<p>v1</p>');
        scope(l).post(postPath(l)).reply(async (_u, body) => {
            expect((await api.patch(`/module/comments/${id}`, { body: '<p>v2 in flight</p>' }, fx.owner)).status).toBe(200);
            const payload = commentWebhookPayload({ route: 'github', action: 'created', repo: l.repo, issueNumber: 1, commentId: 555, body: (body as Recorded).body });
            await postWebhook({ api, route: 'github', body: payload, headers: webhookHeaders({ route: 'github', body: payload, secret: SECRET }) });
            return [201, created(l)];
        });
        await runOutbound(id);
        expect(await commentRow(id)).toMatchObject({ outbound_version: 1, outbound_posted_version: 0 });

        const edits: Recorded[] = [];
        scope(l).patch(commentPath(l, 555)).reply(200, (_u, b) => {
            edits.push(b as Recorded);
            return { id: 555 };
        });
        await runOutbound(id);
        expect(edits[0].body).toContain('v2 in flight');
        expect((await commentRow(id)).outbound_posted_version).toBe(1);
    });

    it('T-275 marks the comment deleted on the provider when its update answers 404', async () => {
        const l = await linked();
        const id = await send(l);
        expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
        scope(l).patch(commentPath(l, 555)).reply(404);
        await runOutbound(id);
        expect((await commentRow(id)).outbound_status).toBe('deleted_remote');
        expect((await dto(id)).outbound?.status).toBe('deletedOnProvider');
    });

    describe('T-276 deleting', () => {
        it('deletes the copy of a posted comment and treats 404 and 410 as done', async () => {
            for (const status of [204, 404, 410]) {
                const l = await linked();
                const id = await send(l);
                expectPost(l, () => [201, created(l)]);
                await runOutbound(id);
                expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
                scope(l).delete(commentPath(l, 555)).reply(status);
                await runOutbound(id);
            }
        });

        it('retries a failing delete five times and logs ids only', async () => {
            const l = await linked();
            const id = await send(l, '<p>secret-delete-body</p>');
            expectPost(l, () => [201, created(l)]);
            await runOutbound(id);
            await api.delete(`/module/comments/${id}`, fx.owner);
            enqueueSpy.mockClear();
            const logged: unknown[][] = [];
            const spies = (['warn', 'info', 'error', 'debug'] as const).map((level) => vi.spyOn($logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); }) as never));
            try {
                for (let attempt = 1; attempt <= 5; attempt++) {
                    scope(l).delete(commentPath(l, 555)).reply(502);
                    await runOutbound(id);
                }
            } finally {
                for (const spy of spies) spy.mockRestore();
            }
            expect(startAfters()).toHaveLength(4);
            expect(JSON.stringify(logged)).not.toContain('secret-delete-body');
        });

        it('makes no call for a comment deleted before it was ever sent', async () => {
            const l = await linked();
            const id = await send(l);
            await api.delete(`/module/comments/${id}`, fx.owner);
            await runOutbound(id);
        });

        it('searches for a comment whose POST outcome is unknown and deletes what it finds', async () => {
            const l = await linked();
            const id = await send(l);
            const recorded: Recorded[] = [];
            scope(l).post(postPath(l)).reply(async (_u, body) => {
                recorded.push(body as Recorded);
                throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
            });
            await runOutbound(id);
            await api.delete(`/module/comments/${id}`, fx.owner);
            expectSearch(l, [apiComment({ provider: 'github', id: 558, body: recorded[0].body })]);
            scope(l).delete(commentPath(l, 558)).reply(204);
            await runOutbound(id);

            const other = await send(l);
            scope(l).post(postPath(l)).replyWithError({ code: 'ETIMEDOUT' });
            await runOutbound(other);
            await api.delete(`/module/comments/${other}`, fx.owner);
            expectSearch(l, []);
            await runOutbound(other);
        });
    });

    describe('T-277 stop conditions', () => {
        it('marks a pending comment failed and calls nobody once sending is off or the integration is inactive', async () => {
            const viaSettings = await linked();
            const a = await send(viaSettings);
            expect((await api.patch('/module/integrations/comment-settings', { integrationId: viaSettings.integrationId, sendComments: false }, fx.owner)).status).toBe(200);
            await runOutbound(a);
            expect(await commentRow(a)).toMatchObject({ outbound_status: 'failed', outbound_error: 'sending_off' });

            const inactive = await linked();
            const b = await send(inactive);
            await setColumns({ table: 'tasks.integrations', id: inactive.integrationId, values: { is_active: false } });
            await runOutbound(b);
            expect(await commentRow(b)).toMatchObject({ outbound_status: 'failed', outbound_error: 'sending_off' });
        });

        it('marks it not linked after the task moved or the integration was deleted (G-6)', async () => {
            const moved = await linked();
            const a = await send(moved);
            await Database.getInstance().query('DELETE FROM tasks.integration_task_map WHERE task_id = $1', [moved.taskId]);
            await Database.getInstance().query('UPDATE tasks.tasks SET goal_id = $1 WHERE id = $2', [otherGoalId, moved.taskId]);
            await runOutbound(a);
            expect(await commentRow(a)).toMatchObject({ outbound_status: 'failed', outbound_error: 'not_linked' });

            const removed = await linked();
            const b = await send(removed);
            await Database.getInstance().query('DELETE FROM tasks.integrations WHERE id = $1', [removed.integrationId]);
            await runOutbound(b);
            expect(await commentRow(b)).toMatchObject({ outbound_status: 'failed', outbound_error: 'not_linked', outbound_integration_id: null });
        });

        it('leaves a posted comment alone when its edit is queued after sending was turned off', async () => {
            const l = await linked();
            const id = await send(l);
            expectPost(l, () => [201, created(l)]);
            await runOutbound(id);
            await Database.getInstance().query('UPDATE tv_comments.comments SET outbound_version = outbound_version + 1 WHERE id = $1', [id]);
            await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_outbound_enabled: false } });
            await runOutbound(id);
            expect((await commentRow(id)).outbound_status).toBe('posted');
        });
    });


    describe('round 1 fixes', () => {
        it('B7 posts with a renewed token after one 401 and records the comment once', async () => {
            const l = await linked();
            const id = await send(l);
            scope(l).post(postPath(l)).reply(401, { message: 'Bad credentials' });
            expectSearch(l, [], true);
            const recorded = expectPost(l, () => [201, created(l, 571)]);
            await runOutbound(id);
            expect(recorded).toHaveLength(1);
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'posted', provider_comment_id: '571' });
        });

        it('R2-4 renews a rejected GitHub App token with a freshly fetched installation token', async () => {
            const l = await linked({ c: CASES[1] });
            const id = await send(l);
            const fresh = nock(PROVIDER_API.github).post(/\/app\/installations\/\d+\/access_tokens/)
                .reply(201, { token: 'ghs-fresh', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
            scope(l).post(postPath(l)).matchHeader('authorization', /ghs-out/).reply(401, { message: 'Bad credentials' });
            expectSearch(l, [], true);
            const recorded: Recorded[] = [];
            scope(l).post(postPath(l)).matchHeader('authorization', /ghs-fresh/).reply(201, (_uri, body) => {
                recorded.push(body as Recorded);
                return created(l, 577);
            });
            await runOutbound(id);
            expect(fresh.isDone()).toBe(true);
            expect(recorded).toHaveLength(1);
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'posted', provider_comment_id: '577' });
        });

        it('R2-5 keeps the comment posted when removing a duplicate provider copy fails', async () => {
            const l = await linked();
            const id = await send(l);
            scope(l).post(postPath(l)).reply(async () => {
                await Database.getInstance().query(
                    `UPDATE tv_comments.comments SET provider_comment_id = '600', outbound_status = 'posted', outbound_posted_version = 0, external_url = 'https://github.com/x#600' WHERE id = $1`,
                    [id],
                );
                return [201, created(l, 578)];
            });
            const duplicate = scope(l).delete(commentPath(l, 578)).reply(502);
            await runOutbound(id);
            expect(duplicate.isDone()).toBe(true);
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'posted', provider_comment_id: '600', outbound_error: null });
        });

        it('B16 posts nothing when the comment is deleted after the lease was taken', async () => {
            const l = await linked();
            const id = await send(l);
            const { CommentsExternalRepository } = await import('../../comments/CommentsExternalRepository');
            const original = CommentsExternalRepository.prototype.markAttempt;
            const spy = vi.spyOn(CommentsExternalRepository.prototype, 'markAttempt').mockImplementation(async function (this: unknown, commentId: number) {
                await Database.getInstance().query('UPDATE tv_comments.comments SET deleted_at = now() WHERE id = $1', [commentId]);
                return original.call(this, commentId);
            } as never);
            let posts = 0;
            scope(l).post(postPath(l)).optionally().reply(() => { posts++; return [201, created(l, 572)]; });
            try {
                await runOutbound(id);
            } finally {
                spy.mockRestore();
            }
            expect(posts).toBe(0);
            expect(await commentRow(id)).toMatchObject({ provider_comment_id: null, outbound_attempted_at: null });
        });

        it('B16 posts nothing when the comment stopped waiting after the lease was taken', async () => {
            const l = await linked();
            const id = await send(l);
            const { CommentsExternalRepository } = await import('../../comments/CommentsExternalRepository');
            const original = CommentsExternalRepository.prototype.markAttempt;
            const spy = vi.spyOn(CommentsExternalRepository.prototype, 'markAttempt').mockImplementation(async function (this: unknown, commentId: number) {
                await Database.getInstance().query(`UPDATE tv_comments.comments SET outbound_status = 'failed', outbound_error = 'sending_off' WHERE id = $1`, [commentId]);
                return original.call(this, commentId);
            } as never);
            let posts = 0;
            scope(l).post(postPath(l)).optionally().reply(() => { posts++; return [201, created(l, 573)]; });
            try {
                await runOutbound(id);
            } finally {
                spy.mockRestore();
            }
            expect(posts).toBe(0);
            expect((await commentRow(id)).provider_comment_id).toBeNull();
        });

        it('B4 deletes the provider copy of a comment whose edit failed', async () => {
            const l = await linked();
            const id = await send(l);
            expectPost(l, () => [201, created(l, 574)]);
            await runOutbound(id);
            await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
            scope(l).patch(commentPath(l, 574)).reply(422, { message: 'nope' });
            await runOutbound(id);
            expect((await commentRow(id)).outbound_status).toBe('failed');
            expect((await dto(id)).outbound).toMatchObject({ status: 'failed', deleteFollows: true, url: commentLink({ ...issueArgs(l), commentId: 574 }) });

            enqueueSpy.mockClear();
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            expect(outboundEnqueueCalls(enqueueSpy).map((call) => call.commentId)).toEqual([id]);
            const removed = scope(l).delete(commentPath(l, 574)).reply(204);
            await runOutbound(id);
            expect(removed.isDone()).toBe(true);
        });

        it('B4 keeps the provider copy when the comment is deleted while sending is off', async () => {
            const l = await linked();
            const id = await send(l);
            expectPost(l, () => [201, created(l, 575)]);
            await runOutbound(id);
            await setColumns({ table: 'tasks.integrations', id: l.integrationId, values: { comments_outbound_enabled: false } });
            expect((await dto(id)).outbound?.deleteFollows).toBe(false);
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            let deletes = 0;
            scope(l).delete(commentPath(l, 575)).optionally().reply(() => { deletes++; return [204, '']; });
            await runOutbound(id);
            expect(deletes).toBe(0);
            expect((await commentRow(id)).deleted_at).not.toBeNull();
        });

        it('B1 gives up on a provider that does not answer within the request timeout and retries later', async () => {
            const l = await linked();
            const id = await send(l);
            enqueueSpy.mockClear();
            const { providerHttp, PROVIDER_TIMEOUT_MS } = await import('../providers/provider-http');
            expect(PROVIDER_TIMEOUT_MS).toBe(20_000);
            expect(providerHttp.defaults.timeout).toBe(PROVIDER_TIMEOUT_MS);
            expect(providerHttp.defaults.maxContentLength).toBe(20 * 1024 * 1024);
            const original = providerHttp.defaults.timeout;
            providerHttp.defaults.timeout = 300;
            scope(l).post(postPath(l)).delay(2000).reply(201, created(l, 576));
            const started = Date.now();
            try {
                await runOutbound(id);
            } finally {
                providerHttp.defaults.timeout = original;
            }
            expect(Date.now() - started).toBeLessThan(1800);
            const row = await commentRow(id);
            expect(row).toMatchObject({ outbound_status: 'pending', provider_comment_id: null, outbound_attempts: 1 });
            expect(row.outbound_attempted_at).not.toBeNull();
            expect(startAfters()).toEqual([30]);
            const lease = await Database.getInstance().query<{ free: boolean }>('SELECT (outbound_locked_until IS NULL OR outbound_locked_until < now()) AS free FROM tv_comments.comments WHERE id = $1', [id]);
            expect(lease.rows[0].free).toBe(true);
        });
    });

    it('T-278 refuses a provider id that is not a number without any request (G-22)', async () => {
        const l = await linked();
        const id = await send(l);
        expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        await Database.getInstance().query(`UPDATE tv_comments.comments SET provider_comment_id = '1/../../hooks', outbound_version = 1 WHERE id = $1`, [id]);
        await runOutbound(id);
    });

    it('T-279 a posted comment that comes back in the per-task sync is not imported', async () => {
        const l = await linked();
        const id = await send(l);
        const recorded = expectPost(l, () => [201, created(l)]);
        await runOutbound(id);
        nockListing({ ...issueArgs(l), pages: [[apiComment({ provider: 'github', id: 555, body: recorded[0].body })]] });
        await clearExternalActions({ userIds: [fx.ownerId], kind: 'sync' });
        expect((await api.post(`/module/comments/task/${l.taskId}/external/sync`, {}, fx.owner)).status).toBe(200);
        expect(await commentsOfTask(l.taskId)).toHaveLength(1);
    });

    it('T-280 broadcasts a status change of a reply with the id of its root', async () => {
        const l = await linked();
        const root = (await api.post(`/module/comments/task/${l.taskId}`, { body: '<p>root</p>' }, fx.owner)).data.response.id as number;
        const reply = await send(l, '<p>reply</p>', fx.owner, { parentId: root });
        expectPost(l, () => [201, created(l)]);
        const sent = broadcasts.length;
        await runOutbound(reply);
        await vi.waitFor(() => expect(syncedBroadcasts({ captured: broadcasts.slice(sent), taskId: l.taskId }).map((b) => b.data.rootIds)).toContainEqual([root]));
        expect(sendAsync).not.toHaveBeenCalled();
    });

    describe('I3: comment settings', () => {
        const settings = (body: Record<string, unknown>, auth: SpecAuth = fx.owner) => api.patch('/module/integrations/comment-settings', body, auth);

        it('T-290 starts with sending off and the switch off', async () => {
            const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `cout/fresh-${stamp}`, accessToken: 'tok' });
            const item = ((await api.get(`/module/integrations?projectId=${goalId}`, fx.owner)).data.response as { id: number; commentSettings: unknown }[]).find((i) => i.id === integrationId);
            expect(item?.commentSettings).toEqual({ sendComments: false, composerDefaultOn: false });
        });

        it.each([
            ['gh', { private: false }, 'public'],
            ['gl', { visibility: 'internal' }, 'internal'],
            ['gt', { private: true }, 'private'],
            ['app', { private: true }, 'private'],
        ] as const)('T-291 turning sending on for %s stores the repository visibility', async (key, answer, expected) => {
            const c = CASES.find((item) => item.key === key)!;
            const l = await linked({ c, values: { comments_outbound_enabled: false } });
            const path = c.provider === 'gitlab' ? `/projects/${l.projectId}` : `/repos/${l.repo}`;
            nock(PROVIDER_API[c.provider]).get(path).reply(200, answer);
            const response = await settings({ integrationId: l.integrationId, sendComments: true });
            expect(response.status).toBe(200);
            expect(response.data.response).toMatchObject({ commentSettings: { sendComments: true }, repoVisibility: expected });
        });

        it('T-291 still turns sending on when the visibility check fails', async () => {
            const l = await linked({ values: { comments_outbound_enabled: false } });
            nock(PROVIDER_API.github).get(`/repos/${l.repo}`).reply(500);
            const response = await settings({ integrationId: l.integrationId, sendComments: true });
            expect(response.status).toBe(200);
            expect(response.data.response).toMatchObject({ commentSettings: { sendComments: true }, repoVisibility: null });
        });

        it('T-292 changes only the switch default', async () => {
            const l = await linked({ values: { comments_outbound_enabled: false } });
            const response = await settings({ integrationId: l.integrationId, composerDefaultOn: true });
            expect(response.data.response.commentSettings).toEqual({ sendComments: false, composerDefaultOn: true });
        });

        it('T-293 refuses members and tokens without the manage permission', async () => {
            const l = await linked();
            const viewer = await fx.addMember({ label: 'viewer', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, INTEGRATIONS_CAN_VIEW] });
            const token = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT, INTEGRATIONS_CAN_VIEW] });
            const stranger = await fx.createUser({ label: 'stranger' });
            expect((await settings({ integrationId: l.integrationId, composerDefaultOn: true }, viewer.auth)).status).toBe(403);
            expect((await settings({ integrationId: l.integrationId, composerDefaultOn: true }, token)).status).toBe(403);
            const foreign = await settings({ integrationId: l.integrationId, composerDefaultOn: true }, stranger.auth);
            expect(foreign.status).toBeGreaterThanOrEqual(400);
            expect(foreign.status).toBeLessThan(500);
            expect((await api.patch('/module/integrations/comment-settings', { integrationId: l.integrationId, composerDefaultOn: true })).status).toBe(401);
            const manager = await fx.addMember({ label: 'manager', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, INTEGRATIONS_CAN_VIEW, INTEGRATIONS_CAN_MANAGE] });
            expect((await settings({ integrationId: l.integrationId, composerDefaultOn: true }, manager.auth)).status).toBe(200);
        });

        it.each([
            ['no field', {}],
            ['a text flag', { sendComments: 'yes' }],
            ['a number flag', { sendComments: 1 }],
            ['a null flag', { sendComments: null }],
        ])('T-294 refuses %s', async (_name, extra) => {
            const l = await linked();
            expect((await settings({ integrationId: l.integrationId, ...extra })).status).toBe(400);
        });

        it.each(['abc', -1, 0, 1.5, null])('T-294 answers 4xx for the integration id %j', async (integrationId) => {
            const response = await settings({ integrationId, composerDefaultOn: true });
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
        });

        it('T-294 ignores fields it does not own', async () => {
            const l = await linked({ values: { comments_sync_state: 'failed' } });
            const before = await integrationColumns(l.integrationId);
            await settings({ integrationId: l.integrationId, composerDefaultOn: true, repoVisibility: 'private', isActive: false, commentsSyncState: 'done' });
            const after = await integrationColumns(l.integrationId);
            expect([after.repo_visibility, after.is_active, after.comments_sync_state]).toEqual([before.repo_visibility, before.is_active, before.comments_sync_state]);
        });

        it('T-295/G-23 refuses an integration without repository and allows a turned-off one', async () => {
            const bare = await insertIntegration({ provider: 'github', projectId: goalId, accessToken: 'tok' });
            expect((await settings({ integrationId: bare, composerDefaultOn: true })).status).toBe(409);
            const off = await linked({ values: { is_active: false } });
            expect((await settings({ integrationId: off.integrationId, composerDefaultOn: true })).status).toBe(200);
        });

        it('T-297 turning sending off hides it from C4, refuses the flag and keeps posted links', async () => {
            const l = await linked();
            const id = await send(l);
            expectPost(l, () => [201, created(l)]);
            await runOutbound(id);
            expect((await settings({ integrationId: l.integrationId, sendComments: false })).status).toBe(200);
            await setColumns({ table: 'tasks.integration_task_map', id: l.taskId, secondsAgo: { comments_synced_at: 0 } });
            const info = await api.get(`/module/comments/task/${l.taskId}/external`, fx.owner);
            expect(info.data.response).toMatchObject({ reconcile: 'throttled', sending: { enabled: false } });
            expect((await api.post(`/module/comments/task/${l.taskId}`, { body: '<p>x</p>', postExternal: true }, fx.owner)).status).toBe(409);
            expect((await dto(id)).outbound).toMatchObject({ status: 'posted', url: commentLink({ ...issueArgs(l), commentId: 555 }) });
        });
    });
});
