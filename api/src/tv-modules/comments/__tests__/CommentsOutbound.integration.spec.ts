import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { eventBus } from '../../../core/EventBus';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import {
    CommentSpecFixtures,
    captureBroadcasts,
    commentRow,
    commentsOfTask,
    insertImportedComment,
    insertIntegration,
    insertSentComment,
    linkIssue,
    outboundEnqueueCalls,
    setColumns,
    settle,
    spyOutboundEnqueue,
    type CapturedBroadcast,
    type SpecAuth,
    type SpecMember,
    type SpecUser,
} from '../../integrations/__tests__/support';
import type { CommentDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1863;
const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    timeout: 4000,
});

const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE, COMMENT_CAN_POST_EXTERNAL } = GoalPermissions;
const FORBIDDEN_TEXT = 'Posting to the provider needs the permission to post comments externally';
const RETRY_FORBIDDEN_TEXT = 'Posting to GitHub needs the permission to post comments externally';
const UNAVAILABLE_TEXT = 'Sending comments to the provider is not available for this task';
const LOST_PERMISSION_TEXT = 'You can no longer update the copy on GitHub';

type Wrapped<T> = { response: T };
type Linked = { integrationId: number; taskId: number };

const fx = new CommentSpecFixtures({ api, label: 'outbound' });
let server: http.Server;
let goalId = 0;
let otherGoalId = 0;
let main: Linked;
let unlinkedTaskId = 0;
let poster: SpecMember;
let writer: SpecMember;
let moderator: SpecMember;
let reader: SpecMember;
let noView: SpecMember;
let outsider: SpecUser;
let tokPost: SpecAuth;
let tokNoPost: SpecAuth;
let tokUnrestricted: SpecAuth;
let ownerScoped: SpecAuth;
let posterNoPost: SpecAuth;
let broadcasts: CapturedBroadcast[];
let enqueueSpy: Awaited<ReturnType<typeof spyOutboundEnqueue>>;
let repoSeq = 0;

const create = (taskId: number, body: Record<string, unknown>, auth: SpecAuth = fx.owner) =>
    api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, body, auth);
const retry = (commentId: number, auth: SpecAuth = fx.owner) => api.post<Wrapped<CommentDto>>(`/module/comments/${commentId}/external/retry`, {}, auth);
const getOne = async (commentId: number, auth: SpecAuth = fx.owner) => (await api.get<Wrapped<CommentDto>>(`/module/comments/${commentId}`, auth)).data.response;
const enqueuedIds = () => outboundEnqueueCalls(enqueueSpy).map((call) => call.commentId);

async function linked(overrides: Record<string, unknown> = {}): Promise<Linked> {
    const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `o/r-${fx.run}-${++repoSeq}`, accessToken: 'gh-token' });
    await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comments_outbound_enabled: true, ...overrides } });
    const taskId = await linkIssue({ integrationId, goalId, issueNumber: 1 });
    return { integrationId, taskId };
}

type PostedArgs = Linked & { authorId: number; version?: number };
let providerSeq = 1000;
const lastPostedUrl = { value: '' };

const posted = (args: PostedArgs) => {
    const providerCommentId = String(++providerSeq);
    lastPostedUrl.value = `https://github.com/o/r/issues/1#issuecomment-${providerCommentId}`;
    return insertSentComment({
        taskId: args.taskId, integrationId: args.integrationId, authorId: args.authorId, status: 'posted', providerCommentId,
        url: lastPostedUrl.value, postedVersion: args.version ?? 0, version: args.version ?? 0,
    });
};

describe('Comments sent to the provider: the comments side', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        broadcasts = captureBroadcasts();
        enqueueSpy = await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('comments-outbound');
        otherGoalId = await fx.createGoal('comments-outbound-other');
        main = await linked();
        unlinkedTaskId = await fx.createTask(goalId);
        const base = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW];
        poster = await fx.addMember({ label: 'poster', goalId, permissions: [...base, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
        writer = await fx.addMember({ label: 'writer', goalId, permissions: [...base, COMMENT_CAN_ADD] });
        moderator = await fx.addMember({ label: 'moderator', goalId, permissions: [...base, COMMENT_CAN_MANAGE] });
        reader = await fx.addMember({ label: 'reader', goalId, permissions: base });
        noView = await fx.addMember({ label: 'noview', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD] });
        outsider = await fx.createUser({ label: 'outsider' });
        tokPost = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
        tokNoPost = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD] });
        tokUnrestricted = await fx.issueToken({ permissions: [] });
        ownerScoped = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD] });
        posterNoPost = await fx.issueToken({ permissions: [...base, COMMENT_CAN_ADD], auth: poster.auth });
    }, 60000);

    beforeEach(() => {
        enqueueSpy.mockClear();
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

    describe('C1: creating with postExternal', () => {
        it('T-80 queues the owner comment for the provider in the same request', async () => {
            const response = await create(main.taskId, { body: '<p>hi</p>', postExternal: true });
            expect(response.status).toBe(200);
            const dto = response.data.response;
            expect(dto.outbound).toEqual({ provider: 'github', status: 'sending', url: null, error: null, deleteFollows: false });
            expect(dto.external).toBeNull();

            const row = await commentRow(dto.id);
            expect(row).toMatchObject({ origin: 'taskview', provider: 'github', outbound_status: 'pending', outbound_integration_id: main.integrationId, provider_comment_id: null });
            const queuedAge = await Database.getInstance().query<{ s: number }>('SELECT extract(epoch FROM now() - outbound_queued_at) AS s FROM tv_comments.comments WHERE id = $1', [dto.id]);
            expect(Math.abs(Number(queuedAge.rows[0].s))).toBeLessThan(5);
            expect(enqueuedIds()).toEqual([dto.id]);
        });

        it('T-81 queues a comment of a member holding the permission', async () => {
            const response = await create(main.taskId, { body: '<p>poster</p>', postExternal: true }, poster.auth);
            expect(response.status).toBe(200);
            expect(response.data.response.outbound?.status).toBe('sending');
            expect(enqueuedIds()).toEqual([response.data.response.id]);
        });

        it('T-82 refuses a member without the permission and saves nothing; without the flag the comment is ordinary', async () => {
            const before = (await commentsOfTask(main.taskId)).length;
            const refused = await create(main.taskId, { body: '<p>w</p>', postExternal: true }, writer.auth);
            expect(refused.status).toBe(403);
            expect(refused.data).toBe(FORBIDDEN_TEXT);
            expect(await commentsOfTask(main.taskId)).toHaveLength(before);
            expect(enqueueSpy).not.toHaveBeenCalled();

            const plain = await create(main.taskId, { body: '<p>w</p>', postExternal: false }, writer.auth);
            expect(plain.status).toBe(200);
            expect(plain.data.response.outbound).toBeNull();
            expect((await commentRow(plain.data.response.id)).origin).toBeNull();
        });

        it('T-83 intersects the permission with the token scope, the owner included', async () => {
            expect((await create(main.taskId, { body: '<p>a</p>', postExternal: true }, tokNoPost)).status).toBe(403);
            expect((await create(main.taskId, { body: '<p>a</p>', postExternal: true }, ownerScoped)).status).toBe(403);
            const scoped = await create(main.taskId, { body: '<p>b</p>', postExternal: true }, tokPost);
            expect(scoped.data.response.outbound?.status).toBe('sending');
            const unrestricted = await create(main.taskId, { body: '<p>c</p>', postExternal: true }, tokUnrestricted);
            expect(unrestricted.data.response.outbound?.status).toBe('sending');
        });

        it('T-84 refuses the flag while sending is off; without it the comment is ordinary', async () => {
            const off = await linked({ comments_outbound_enabled: false });
            const refused = await create(off.taskId, { body: '<p>x</p>', postExternal: true });
            expect(refused.status).toBe(409);
            expect(refused.data).toBe(UNAVAILABLE_TEXT);
            expect(await commentsOfTask(off.taskId)).toEqual([]);

            for (const body of [{ body: '<p>y</p>', postExternal: false }, { body: '<p>z</p>' }]) {
                const plain = await create(off.taskId, body);
                expect(plain.status).toBe(200);
                expect(plain.data.response.outbound).toBeNull();
            }
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('T-85 refuses every task that has no live link to a sending integration', async () => {
            const inactive = await linked({ is_active: false });
            const noRepo = await linked();
            await setColumns({ table: 'tasks.integrations', id: noRepo.integrationId, values: { repo_full_name: null } });
            const appWithoutInstallation = await linked({ auth_type: 'github_app', installation_id: null });
            const moved = await linked();
            await Database.getInstance().query('DELETE FROM tasks.integration_task_map WHERE task_id = $1', [moved.taskId]);
            await Database.getInstance().query('UPDATE tasks.tasks SET goal_id = $1 WHERE id = $2', [otherGoalId, moved.taskId]);
            const drift = await linked();
            await Database.getInstance().query('UPDATE tasks.integrations SET project_id = $1 WHERE id = $2', [otherGoalId, drift.integrationId]);

            for (const taskId of [unlinkedTaskId, inactive.taskId, noRepo.taskId, appWithoutInstallation.taskId, drift.taskId]) {
                const before = (await commentsOfTask(taskId)).length;
                const response = await create(taskId, { body: '<p>x</p>', postExternal: true });
                expect(response.status, `task ${taskId}`).toBe(409);
                expect(response.data).toBe(UNAVAILABLE_TEXT);
                expect(await commentsOfTask(taskId)).toHaveLength(before);
            }
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('T-86 checks the permission before the target (G-8)', async () => {
            const response = await create(unlinkedTaskId, { body: '<p>x</p>', postExternal: true }, writer.auth);
            expect(response.status).toBe(403);
            expect(response.data).toBe(FORBIDDEN_TEXT);
        });

        it.each([['a string', 'true'], ['a number', 1], ['null', null], ['an object', {}]])('T-87 refuses %s as the flag', async (_name, value) => {
            const before = (await commentsOfTask(main.taskId)).length;
            const response = await create(main.taskId, { body: '<p>x</p>', postExternal: value });
            expect(response.status).toBe(400);
            expect(await commentsOfTask(main.taskId)).toHaveLength(before);
        });

        it('T-87 ignores an unknown extra key', async () => {
            const response = await create(main.taskId, { body: '<p>x</p>', postExternalTo: 'gitlab' });
            expect(response.status).toBe(200);
            expect(response.data.response.outbound).toBeNull();
        });

        it('T-101 takes the integration and status from the server, never from the body', async () => {
            const foreign = await insertIntegration({ provider: 'gitlab', projectId: otherGoalId, repoFullName: `x/y-${fx.run}`, repoExternalId: '1' });
            const response = await create(main.taskId, {
                body: '<p>x</p>', postExternal: true, origin: 'provider', outboundStatus: 'posted', providerCommentId: '1', outboundIntegrationId: foreign,
            });
            expect(response.status).toBe(200);
            expect(await commentRow(response.data.response.id)).toMatchObject({
                origin: 'taskview', outbound_integration_id: main.integrationId, outbound_status: 'pending', provider_comment_id: null, provider: 'github',
            });
        });

        it('T-100 notifies like any comment: mention, auto-follow and the created event, no external event', async () => {
            const emitSpy = vi.spyOn(eventBus, 'emit');
            try {
                const response = await create(main.taskId, {
                    body: `<p>ping <span data-type="mention" data-id="${writer.id}" data-label="w" class="mention">@w</span></p>`,
                    postExternal: true,
                });
                expect(response.status).toBe(200);
                const id = response.data.response.id;
                const events = emitSpy.mock.calls.map((call) => call[0]);
                expect(events.filter((e) => e === 'comment.created')).toHaveLength(1);
                expect(events).not.toContain('comment.externalChanged');

                let notified: { user_id: number }[] = [];
                for (let attempt = 0; attempt < 40 && notified.length === 0; attempt++) {
                    notified = (await Database.getInstance().query<{ user_id: number }>('SELECT user_id FROM tasks.notifications WHERE comment_id = $1', [id])).rows;
                    await settle(50);
                }
                expect(notified.map((n) => n.user_id)).toContain(writer.id);
                const state = await Database.getInstance().query<{ subscribed: boolean | null }>(
                    'SELECT subscribed FROM tv_comments.comment_task_states WHERE task_id = $1 AND user_id = $2', [main.taskId, fx.ownerId],
                );
                expect(state.rows).toHaveLength(1);
            } finally {
                emitSpy.mockRestore();
            }
        });

        it('T-102 broadcasts the usual change without a body and no sync event', async () => {
            const sent = broadcasts.length;
            const response = await create(main.taskId, { body: '<p>secret-body-102</p>', postExternal: true });
            await settle();
            const mine = broadcasts.slice(sent).filter((b) => b.data.taskId === main.taskId);
            expect(mine.some((b) => b.event === 'comments.changed' && b.data.commentId === response.data.response.id)).toBe(true);
            expect(mine.some((b) => b.event === 'comments.synced')).toBe(false);
            expect(JSON.stringify(mine)).not.toContain('secret-body-102');
        });

        it('T-103 sends replies under imported and under TaskView-only parents', async () => {
            const importedParent = await insertImportedComment({ taskId: main.taskId, provider: 'github', providerCommentId: `103${fx.run % 10000}` });
            const localParent = (await create(main.taskId, { body: '<p>local</p>' })).data.response.id;
            for (const parentId of [importedParent, localParent]) {
                const response = await create(main.taskId, { body: '<p>reply</p>', parentId, postExternal: true });
                expect(response.status).toBe(200);
                expect(response.data.response).toMatchObject({ parentId, outbound: { status: 'sending' } });
            }
        });

        it('T-104 shows a sent comment to a reader and hides it from a member without view', async () => {
            const id = (await create(main.taskId, { body: '<p>v</p>', postExternal: true })).data.response.id;
            expect((await api.get(`/module/comments/${id}`, reader.auth)).status).toBe(200);
            expect((await api.get(`/module/comments/${id}`, noView.auth)).status).toBe(403);
        });
    });

    describe('C2: editing a sent comment', () => {
        it('T-88 bumps the version of a pending comment and queues it again', async () => {
            const id = (await create(main.taskId, { body: '<p>v1</p>', postExternal: true })).data.response.id;
            enqueueSpy.mockClear();
            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response.outbound?.status).toBe('sending');
            expect((await commentRow(id)).outbound_version).toBe(1);
            expect(enqueuedIds()).toEqual([id]);
        });

        it('T-89 bumps the version of a posted comment and keeps its link', async () => {
            const id = await posted({ ...main, authorId: fx.ownerId });
            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response.outbound).toEqual({ provider: 'github', status: 'posted', url: lastPostedUrl.value, error: null, deleteFollows: true });
            expect((await commentRow(id)).outbound_version).toBe(1);
            expect(enqueuedIds()).toEqual([id]);
        });

        it('T-90 refuses an author who lost the permission while sending is on, by session and by token', async () => {
            const author = await fx.addMember({ label: 'demoted', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD] });
            const id = await posted({ ...main, authorId: author.id });
            const before = await commentRow(id);
            const refused = await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, author.auth);
            expect(refused.status).toBe(403);
            expect(refused.data).toBe(LOST_PERMISSION_TEXT);
            const after = await commentRow(id);
            expect([after.body, after.outbound_version]).toEqual([before.body, before.outbound_version]);

            const posterComment = await posted({ ...main, authorId: poster.id });
            expect((await api.patch(`/module/comments/${posterComment}`, { body: '<p>v2</p>' }, posterNoPost)).status).toBe(403);
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('T-91 edits locally only while sending is off and does not bump the version (G-9)', async () => {
            const off = await linked();
            const id = await posted({ ...off, authorId: fx.ownerId });
            await setColumns({ table: 'tasks.integrations', id: off.integrationId, values: { comments_outbound_enabled: false } });
            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${id}`, { body: '<p>local</p>' }, fx.owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response.outbound?.status).toBe('posted');
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'posted', outbound_version: 0 });
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it.each(['deleted_remote', 'failed'] as const)('T-92 edits a %s comment locally only', async (status) => {
            const id = await insertSentComment({ ...main, authorId: fx.ownerId, status, error: status === 'failed' ? 'provider_error' : null, providerCommentId: status === 'failed' ? null : '557', url: status === 'failed' ? null : 'https://github.com/o/r/issues/1#issuecomment-557' });
            expect((await api.patch(`/module/comments/${id}`, { body: '<p>local</p>' }, fx.owner)).status).toBe(200);
            expect((await commentRow(id)).outbound_status).toBe(status);
            expect(enqueueSpy).not.toHaveBeenCalled();
        });
    });

    describe('C3: deleting a sent comment', () => {
        it('T-93 deletes locally and queues the remote delete while sending is on', async () => {
            const id = await posted({ ...main, authorId: fx.ownerId });
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            expect((await commentRow(id)).deleted_at).not.toBeNull();
            expect(enqueuedIds()).toEqual([id]);
        });

        it('T-94 lets a moderator delete a posted comment of someone else and queues the remote delete', async () => {
            const id = await posted({ ...main, authorId: poster.id });
            expect((await api.delete(`/module/comments/${id}`, moderator.auth)).status).toBe(200);
            expect(enqueuedIds()).toEqual([id]);
        });

        it('T-95 deletes locally while sending is off and still hands the row to the runner, which decides (B4)', async () => {
            const off = await linked();
            const id = await posted({ ...off, authorId: fx.ownerId });
            await setColumns({ table: 'tasks.integrations', id: off.integrationId, values: { comments_outbound_enabled: false } });
            expect((await getOne(id)).outbound?.deleteFollows).toBe(false);
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            expect((await commentRow(id)).deleted_at).not.toBeNull();
            expect(enqueuedIds()).toEqual([id]);
        });

        it('B4 deletes the provider copy of a comment whose edit failed, and says so before', async () => {
            const id = await insertSentComment({
                ...main, authorId: fx.ownerId, status: 'failed', error: 'provider_error', providerCommentId: String(++providerSeq),
                url: 'https://github.com/o/r/issues/1#issuecomment-x', version: 2, postedVersion: 1,
            });
            expect((await getOne(id)).outbound).toMatchObject({ status: 'failed', deleteFollows: true });
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            expect(enqueuedIds()).toEqual([id]);
        });

        it('B4 queues the delete of a comment whose post is outstanding, and of nothing never attempted', async () => {
            const attempted = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', attemptedSecondsAgo: 5, attemptVersion: 0 });
            const never = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', attemptedSecondsAgo: null });
            expect((await getOne(attempted)).outbound?.deleteFollows).toBe(true);
            expect((await getOne(never)).outbound?.deleteFollows).toBe(false);
            expect((await api.delete(`/module/comments/${attempted}`, fx.owner)).status).toBe(200);
            expect((await api.delete(`/module/comments/${never}`, fx.owner)).status).toBe(200);
            expect(enqueuedIds()).toEqual([attempted]);
        });

        it('B4 reports no following delete once the task is no longer linked or the integration is off', async () => {
            const unlinked = await linked();
            const a = await posted({ ...unlinked, authorId: fx.ownerId });
            await Database.getInstance().query('DELETE FROM tasks.integration_task_map WHERE task_id = $1', [unlinked.taskId]);
            const inactive = await linked();
            const b = await posted({ ...inactive, authorId: fx.ownerId });
            await setColumns({ table: 'tasks.integrations', id: inactive.integrationId, values: { is_active: false } });
            expect((await getOne(a)).outbound?.deleteFollows).toBe(false);
            expect((await getOne(b)).outbound?.deleteFollows).toBe(false);
        });

        it('B4 lists deleteFollows per comment and reply in the thread', async () => {
            const own = await linked();
            const root = await posted({ ...own, authorId: fx.ownerId });
            const reply = await insertSentComment({ ...own, authorId: fx.ownerId, status: 'pending', attemptedSecondsAgo: null, parentId: root });
            const list = await api.get(`/module/comments/task/${own.taskId}`, fx.owner);
            expect(list.status).toBe(200);
            const thread = list.data.response.items as Array<CommentDto & { replies: CommentDto[] }>;
            const found = thread.find((item) => item.id === root);
            expect(found?.outbound?.deleteFollows).toBe(true);
            expect(found?.replies?.find((item) => item.id === reply)?.outbound?.deleteFollows).toBe(false);
        });

        it('G-25 sends nothing when a comment already deleted on the provider is deleted', async () => {
            const id = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'deleted_remote', providerCommentId: '559', url: 'https://github.com/o/r/issues/1#issuecomment-559' });
            expect((await api.delete(`/module/comments/${id}`, fx.owner)).status).toBe(200);
            expect(enqueueSpy).not.toHaveBeenCalled();
        });
    });

    describe('C6: retry', () => {
        it('T-96 lets the author retry a failed comment and resets the delivery', async () => {
            const id = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'failed', error: 'provider_error', attempts: 5 });
            const response = await retry(id);
            expect(response.status).toBe(200);
            expect(response.data.response.outbound).toMatchObject({ status: 'sending', error: null });
            expect(await commentRow(id)).toMatchObject({ outbound_status: 'pending', outbound_error: null, outbound_attempts: 0 });
            expect(enqueuedIds()).toEqual([id]);
        });

        it('T-96 refuses someone who is not the author, and an author without the permission', async () => {
            const posterFailed = await insertSentComment({ ...main, authorId: poster.id, status: 'failed', error: 'provider_error' });
            expect((await retry(posterFailed, fx.owner)).status).toBe(403);
            const noPost = await retry(posterFailed, posterNoPost);
            expect(noPost.status).toBe(403);
            expect(noPost.data).toBe(RETRY_FORBIDDEN_TEXT);
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('T-96 refuses a posted comment, a fresh pending one and a comment while sending is off', async () => {
            const postedId = await posted({ ...main, authorId: fx.ownerId });
            const pendingId = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending' });
            const off = await linked();
            const offFailed = await insertSentComment({ ...off, authorId: fx.ownerId, status: 'failed', error: 'provider_error' });
            await setColumns({ table: 'tasks.integrations', id: off.integrationId, values: { comments_outbound_enabled: false } });
            for (const id of [postedId, pendingId, offFailed]) expect((await retry(id)).status, `comment ${id}`).toBe(409);
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('B21 refuses a retry by an author who holds the post permission but not comment_can_view', async () => {
            const blind = await fx.addMember({ label: 'blind', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD, COMMENT_CAN_POST_EXTERNAL] });
            const id = await insertSentComment({ ...main, authorId: blind.id, status: 'failed', error: 'provider_error' });
            expect((await retry(id, blind.auth)).status).toBe(403);
            expect((await commentRow(id)).outbound_status).toBe('failed');
            expect(enqueueSpy).not.toHaveBeenCalled();
        });

        it('T-97 shows a comment stuck in sending as failed/stalled and lets its author retry (AC-32, G-5)', async () => {
            const stuck = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', queuedSecondsAgo: 31 * 60 });
            expect((await getOne(stuck)).outbound).toMatchObject({ status: 'failed', error: 'stalled' });
            expect((await retry(stuck)).status).toBe(200);

            const leased = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', queuedSecondsAgo: 31 * 60, lockedSecondsAgo: -60 });
            expect((await getOne(leased)).outbound?.status).toBe('sending');
            const recent = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', queuedSecondsAgo: 29 * 60 });
            expect((await getOne(recent)).outbound?.status).toBe('sending');
        });

        it('T-98 refuses a retry of an imported or a native comment and hides the comment from an outsider', async () => {
            const importedId = await insertImportedComment({ taskId: main.taskId, provider: 'github', providerCommentId: `98${fx.run % 10000}` });
            const native = (await create(main.taskId, { body: '<p>n</p>' })).data.response.id;
            expect((await retry(importedId)).status).toBe(409);
            expect((await retry(native)).status).toBe(409);
            const failed = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'failed', error: 'provider_error' });
            expect((await retry(failed, outsider.auth)).status).toBe(404);
        });
    });

    it('T-99 maps every stored status to the public one and shows no delivery internals', async () => {
        const pendingId = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'pending', attempts: 2, version: 3, lockedSecondsAgo: -30 });
        const postedId = await posted({ ...main, authorId: fx.ownerId });
        const postedUrl = lastPostedUrl.value;
        const failedId = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'failed', error: 'no_access' });
        const remoteId = await insertSentComment({ ...main, authorId: fx.ownerId, status: 'deleted_remote', providerCommentId: '560', url: 'https://github.com/o/r/issues/1#issuecomment-560' });

        expect((await getOne(pendingId)).outbound).toEqual({ provider: 'github', status: 'sending', url: null, error: null, deleteFollows: false });
        expect((await getOne(postedId)).outbound).toEqual({ provider: 'github', status: 'posted', url: postedUrl, error: null, deleteFollows: true });
        expect((await getOne(failedId)).outbound).toEqual({ provider: 'github', status: 'failed', url: null, error: 'no_access', deleteFollows: false });
        expect((await getOne(remoteId)).outbound).toEqual({ provider: 'github', status: 'deletedOnProvider', url: 'https://github.com/o/r/issues/1#issuecomment-560', error: null, deleteFollows: false });

        const dto = await getOne(pendingId);
        expect(Object.keys(dto.outbound!).sort()).toEqual(['deleteFollows', 'error', 'provider', 'status', 'url']);
        const json = JSON.stringify(dto);
        for (const word of ['version', 'attempt', 'locked', 'Integration', 'queued']) expect(json).not.toContain(word);
    });

    it('T-107 accepts any number of sends while the hourly cap is 0', async () => {
        const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => create(main.taskId, { body: `<p>burst ${i}</p>`, postExternal: true })));
        expect(responses.map((r) => r.status)).toEqual(Array(20).fill(200));
    });
});
