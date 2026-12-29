import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import {
    CommentSpecFixtures,
    captureBroadcasts,
    commentRow,
    commentsOfTask,
    countExternalActions,
    insertExternalAction,
    insertIntegration,
    insertSentComment,
    linkIssue,
    setColumns,
    spyOutboundEnqueue,
    type SpecMember,
} from '../../integrations/__tests__/support';
import type { CommentDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

// The cap may be read when the app starts, so this spec has its own process, port and value
process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '2';
process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';

const port = 1870;
const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    timeout: 4000,
});

const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL } = GoalPermissions;
const POSTER = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL];

type Wrapped<T> = { response: T };

const fx = new CommentSpecFixtures({ api, label: 'ratecap' });
let server: http.Server;
let goalId = 0;
let integrationId = 0;
let enqueueSpy: Awaited<ReturnType<typeof spyOutboundEnqueue>>;

const send = (taskId: number, member: SpecMember, postExternal = true) =>
    api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, { body: '<p>x</p>', ...(postExternal ? { postExternal: true } : {}) }, member.auth);

describe('Hourly cap on comments sent to the provider', () => {
    beforeAll(async () => {
        captureBroadcasts();
        enqueueSpy = await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('comments-ratecap');
        integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `o/cap-${fx.run}`, accessToken: 'gh-token' });
        await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comments_outbound_enabled: true } });
    }, 60000);

    beforeEach(() => {
        enqueueSpy.mockClear();
    });

    afterAll(async () => {
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    it('T-105 refuses the third send in an hour, still accepts a comment without the flag and counts per author', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 1 });
        const author = await fx.addMember({ label: 'author', goalId, permissions: POSTER });
        const other = await fx.addMember({ label: 'other', goalId, permissions: POSTER });

        expect((await send(taskId, author)).status).toBe(200);
        expect((await send(taskId, author)).status).toBe(200);
        const before = (await commentsOfTask(taskId)).length;
        const third = await send(taskId, author);
        expect(third.status).toBe(429);
        expect(typeof third.data).toBe('string');
        expect(await commentsOfTask(taskId)).toHaveLength(before);

        const plain = await send(taskId, author, false);
        expect(plain.status).toBe(200);
        expect(plain.data.response.outbound).toBeNull();

        expect((await send(taskId, other)).status).toBe(200);
    });

    it('T-105 does not count a send older than an hour, but counts one deleted within the hour (G-7)', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 2 });
        const author = await fx.addMember({ label: 'aged', goalId, permissions: POSTER });
        await insertSentComment({ taskId, integrationId, authorId: author.id, status: 'posted', providerCommentId: `${fx.run % 100000}1`, createdSecondsAgo: 61 * 60 });
        await insertSentComment({ taskId, integrationId, authorId: author.id, status: 'failed', error: 'provider_error', deleted: true, createdSecondsAgo: 60 });
        await insertExternalAction({ userId: author.id, kind: 'send', secondsAgo: 61 * 60 });
        await insertExternalAction({ userId: author.id, kind: 'send', secondsAgo: 60 });

        expect((await send(taskId, author)).status).toBe(200);
        expect((await send(taskId, author)).status).toBe(429);
    });

    it('T-106 lets exactly two of five parallel sends through', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 3 });
        const author = await fx.addMember({ label: 'burst', goalId, permissions: POSTER });

        const responses = await Promise.all(Array.from({ length: 5 }, () => send(taskId, author)));
        expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 429, 429, 429]);
        const rows = (await commentsOfTask(taskId)).filter((row) => row.author_id === author.id && row.origin === 'taskview');
        expect(rows).toHaveLength(2);
        expect(enqueueSpy).toHaveBeenCalledTimes(2);
    });

    it('B19 counts edits that go to the provider toward the same cap, and leaves local edits alone', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 4 });
        const author = await fx.addMember({ label: 'editor', goalId, permissions: POSTER });
        const id = await insertSentComment({
            taskId, integrationId, authorId: author.id, status: 'posted', providerCommentId: `${fx.run % 100000}4`, createdSecondsAgo: 2 * 3600, queuedSecondsAgo: 2 * 3600,
        });
        const edit = (text: string) => api.patch<Wrapped<CommentDto>>(`/module/comments/${id}`, { body: `<p>${text}</p>` }, author.auth);

        expect((await edit('v1')).status).toBe(200);
        expect((await edit('v2')).status).toBe(200);
        const refused = await edit('v3');
        expect(refused.status).toBe(429);
        expect(typeof refused.data).toBe('string');
        expect(await commentRow(id)).toMatchObject({ body: '<p>v2</p>', outbound_version: 2 });
        expect(enqueueSpy).toHaveBeenCalledTimes(2);

        expect((await send(taskId, author)).status).toBe(429);

        const local = (await send(taskId, author, false)).data.response.id;
        expect((await api.patch(`/module/comments/${local}`, { body: '<p>still fine</p>' }, author.auth)).status).toBe(200);
    });

    it('B19 lets exactly the remaining edits through when they arrive in parallel', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 5 });
        const author = await fx.addMember({ label: 'pedit', goalId, permissions: POSTER });
        const id = await insertSentComment({
            taskId, integrationId, authorId: author.id, status: 'posted', providerCommentId: `${fx.run % 100000}5`, createdSecondsAgo: 2 * 3600, queuedSecondsAgo: 2 * 3600,
        });
        const responses = await Promise.all(Array.from({ length: 5 }, (_, i) => api.patch(`/module/comments/${id}`, { body: `<p>p${i}</p>` }, author.auth)));
        expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 429, 429, 429]);
        expect((await commentRow(id)).outbound_version).toBe(2);
    });

    it('R2-2 does not count a retry toward the hourly cap', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 6 });
        const author = await fx.addMember({ label: 'retrier', goalId, permissions: POSTER });
        const failed = await insertSentComment({ taskId, integrationId, authorId: author.id, status: 'failed', error: 'provider_error' });
        await insertExternalAction({ userId: author.id, kind: 'send', secondsAgo: 30 });

        for (let i = 0; i < 3; i++) {
            const retried = await api.post(`/module/comments/${failed}/external/retry`, {}, author.auth);
            expect(retried.status).toBe(200);
            await Database.getInstance().query(`UPDATE tv_comments.comments SET outbound_status = 'failed', outbound_error = 'provider_error' WHERE id = $1`, [failed]);
        }
        expect(await countExternalActions({ userIds: [author.id], kind: 'send' })).toBe(1);
        expect((await send(taskId, author)).status).toBe(200);
        expect((await send(taskId, author)).status).toBe(429);
    });

    it('R2-3 an author editing a sent comment while replying to it never gets a 500', async () => {
        const taskId = await linkIssue({ integrationId, goalId, issueNumber: 7 });
        const author = await fx.addMember({ label: 'racer', goalId, permissions: POSTER });
        const parent = await insertSentComment({
            taskId, integrationId, authorId: author.id, status: 'posted', providerCommentId: `${fx.run % 100000}7`, createdSecondsAgo: 2 * 3600, queuedSecondsAgo: 2 * 3600,
        });
        const statuses: number[] = [];
        for (let round = 0; round < 8; round++) {
            const answers = await Promise.all([
                api.patch(`/module/comments/${parent}`, { body: `<p>edit ${round}</p>` }, author.auth),
                api.post(`/module/comments/task/${taskId}`, { body: `<p>reply ${round}</p>`, parentId: parent, postExternal: true }, author.auth),
                api.patch(`/module/comments/${parent}`, { body: `<p>edit again ${round}</p>` }, author.auth),
                api.post(`/module/comments/task/${taskId}`, { body: `<p>reply again ${round}</p>`, parentId: parent, postExternal: true }, author.auth),
            ]);
            statuses.push(...answers.map((answer) => answer.status));
        }
        expect(statuses.filter((status) => status >= 500)).toEqual([]);
        expect(statuses.every((status) => status === 200 || status === 429)).toBe(true);
        expect(await countExternalActions({ userIds: [author.id], kind: 'send' })).toBe(2);
    }, 20000);
});
