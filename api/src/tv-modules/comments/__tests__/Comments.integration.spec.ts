import axios, { type AxiosInstance } from 'axios';
import { hashSync } from 'bcryptjs';
import { and, eq, inArray } from 'drizzle-orm';
import fs from 'fs/promises';
import http from 'http';
import { join } from 'path';
import {
    CollaborationUsersSchema,
    CommentFilesSchema,
    CommentMentionsSchema,
    CommentTaskStatesSchema,
    CommentsSchema,
    NotificationsSchema,
    TasksAssigneeSchema,
    UsersSchema,
} from 'taskview-db-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type { FileDto } from '../../files/types';
import type { CommentDto, CommentMentionableDto, CommentPageDto, CommentTaskStateDto, CommentsConfigDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1837;
const MIGRATION_DIR = join(__dirname, '../../../migrations/taskview/sql/1.78.0');
const OWNER_LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';
const RUN = Date.now();

const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
});

type Auth = { headers: { Authorization: string } };
type Member = { id: number; email: string; auth: Auth; collabId: number; roleId: number };
type Wrapped<T> = { response: T };

const db = () => Database.getInstance().dbDrizzle;
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE, FILE_CAN_VIEW } = GoalPermissions;
const READER = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW];
const WRITER = [...READER, COMMENT_CAN_ADD];

let server: http.Server;
let owner: Auth;
let ownerId = 0;
let goalId = 0;
let otherGoalId = 0;
let permissionIds = new Map<string, number>();
const userIds: number[] = [];
const tokenIds: number[] = [];
let memberSeq = 0;

async function login(loginName: string): Promise<Auth> {
    const response = await api.post('/module/auth/login', { login: loginName, password: PASSWORD });
    expect(response.status).toBe(200);
    return { headers: { Authorization: `Bearer ${response.data.access}` } };
}

async function createUser(label: string): Promise<{ id: number; email: string; auth: Auth }> {
    const email = `c-${label}-${RUN}-${++memberSeq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({ login: `c${(RUN % 100000).toString(36)}${memberSeq.toString(36)}`, email, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
        .returning({ id: UsersSchema.id });
    userIds.push(row.id);
    return { id: row.id, email, auth: await login(email) };
}

async function addMember(label: string, permissions: string[], inGoal = goalId): Promise<Member> {
    const user = await createUser(label);
    const invited = await api.post('/module/collaboration', { goalId: inGoal, email: user.email }, owner);
    expect(invited.status).toBe(200);
    const collabId: number = invited.data.response.id;

    const role = await api.post('/module/collaborationroles', { goalId: inGoal, roleName: `${label}-${memberSeq}` }, owner);
    expect(role.status).toBe(200);
    const roleId: number = role.data.response.id;
    for (const permission of permissions) await togglePermission(roleId, permission);

    const assigned = await api.patch('/module/collaboration', { userId: collabId, goalId: inGoal, roles: [roleId] }, owner);
    expect(assigned.status).toBe(200);
    return { ...user, collabId, roleId };
}

async function togglePermission(roleId: number, permission: string) {
    const response = await api.patch('/module/collaborationroles/role-permission', { roleId, permissionId: permissionIds.get(permission) }, owner);
    expect(response.status).toBe(200);
}

async function createTask(description: string, inGoal = goalId, auth = owner): Promise<number> {
    const response = await api.post('/module/tasks', { goalId: inGoal, description }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function post(taskId: number, body: string, extra: { parentId?: number; fileIds?: string[]; auth?: Auth } = {}) {
    return api.post<Wrapped<CommentDto>>(
        `/module/comments/task/${taskId}`,
        { body, ...(extra.parentId ? { parentId: extra.parentId } : {}), ...(extra.fileIds ? { fileIds: extra.fileIds } : {}) },
        extra.auth ?? owner
    );
}

async function list(taskId: number, auth = owner, query = '') {
    return api.get<Wrapped<CommentPageDto>>(`/module/comments/task/${taskId}${query}`, auth);
}

async function upload(name: string, inGoal = goalId): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([`content of ${name}`], { type: 'text/plain' }), name);
    const response = await api.post<Wrapped<FileDto>>(`/module/files/goal/${inGoal}`, form, owner);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function issueToken(allowedPermissions: string[], allowedGoalIds: number[] = []): Promise<Auth> {
    const response = await api.post('/module/api-tokens', { name: 'comments-probe', allowedPermissions, allowedGoalIds }, owner);
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return { headers: { Authorization: `Bearer ${response.data.response.token}` } };
}

const mention = (user: { id: number }, label = 'someone') =>
    `<span data-type="mention" data-id="${user.id}" data-label="${label}" class="mention">@${label}</span>`;

// Notifications are written by event handlers after the response is sent
async function notificationsOf(commentId: number, expected: number) {
    const read = () =>
        db()
            .select({ userId: NotificationsSchema.userId, type: NotificationsSchema.type, taskId: NotificationsSchema.taskId })
            .from(NotificationsSchema)
            .where(eq(NotificationsSchema.commentId, commentId));
    for (let attempt = 0; attempt < 40; attempt++) {
        const rows = await read();
        if (rows.length >= expected && expected > 0) return rows;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return read();
}

describe('Comments module', () => {
    beforeAll(async () => {
        const client = await Database.getInstance().getClient();
        // Integration specs run in parallel and re-apply migration SQL; an advisory lock keeps the DDL from racing.
        await client.query('SELECT pg_advisory_lock(1401067)');
        try {
            const files = (await fs.readdir(MIGRATION_DIR)).filter((file) => /^\d/.test(file)).sort();
            for (const file of files) await client.query(await fs.readFile(join(MIGRATION_DIR, file), 'utf-8'));
        } finally {
            await client.query('SELECT pg_advisory_unlock(1401067)');
            client.release();
        }

        // The spec posts far more comments per minute than a person would
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        server = new App(port).listen();
        owner = await login(OWNER_LOGIN);
        const [ownerRow] = await db().select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.email, OWNER_LOGIN));
        ownerId = ownerRow.id;

        const goal = await api.post('/module/goals', { name: `comments-it-${RUN}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;
        const other = await api.post('/module/goals', { name: `comments-it-other-${RUN}` }, owner);
        expect(other.status).toBe(200);
        otherGoalId = other.data.response.id;

        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));
    }, 30000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        for (const id of [goalId, otherGoalId]) await api.delete('/module/goals', { ...owner, data: { goalId: id } });
        if (userIds.length > 0) {
            const emails = await db().select({ email: UsersSchema.email }).from(UsersSchema).where(inArray(UsersSchema.id, userIds));
            await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails.map((row) => row.email)));
            await db().delete(UsersSchema).where(inArray(UsersSchema.id, userIds));
        }
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    afterEach(() => {
        delete process.env.COMMENTS_MAX_BODY_LENGTH;
        delete process.env.COMMENTS_MAX_FILES;
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
    });

    describe('thread', () => {
        it('returns root comments oldest first with their replies nested', async () => {
            const taskId = await createTask('thread order');
            const first = (await post(taskId, '<p>first</p>')).data.response;
            const second = (await post(taskId, '<p>second</p>')).data.response;
            const replyA = (await post(taskId, '<p>reply a</p>', { parentId: first.id })).data.response;
            const replyB = (await post(taskId, '<p>reply b</p>', { parentId: first.id })).data.response;

            const page = await list(taskId);
            expect(page.status).toBe(200);
            expect(page.data.response.items.map((c) => c.id)).toEqual([first.id, second.id]);
            expect(page.data.response.items[0].replies.map((c) => c.id)).toEqual([replyA.id, replyB.id]);
            expect(page.data.response.items[0].replies[0].parentId).toBe(first.id);
            expect(page.data.response.items[0].author).toEqual({ id: ownerId, name: OWNER_LOGIN });
            expect(page.data.response.nextBeforeId).toBeNull();
        });

        it('pages older root comments without repeating any', async () => {
            const taskId = await createTask('thread paging');
            const ids: number[] = [];
            for (let i = 0; i < 5; i++) ids.push((await post(taskId, `<p>c${i}</p>`)).data.response.id);

            const newest = (await list(taskId, owner, '?limit=2')).data.response;
            expect(newest.items.map((c) => c.id)).toEqual(ids.slice(3));
            expect(newest.nextBeforeId).toBe(ids[3]);

            const middle = (await list(taskId, owner, `?limit=2&beforeId=${newest.nextBeforeId}`)).data.response;
            expect(middle.items.map((c) => c.id)).toEqual(ids.slice(1, 3));

            const oldest = (await list(taskId, owner, `?limit=2&beforeId=${middle.nextBeforeId}`)).data.response;
            expect(oldest.items.map((c) => c.id)).toEqual(ids.slice(0, 1));
            expect(oldest.nextBeforeId).toBeNull();
        });

        it('pages newer root comments forward from a page in the past without repeating or skipping any', async () => {
            const taskId = await createTask('thread paging forward');
            const ids: number[] = [];
            for (let i = 0; i < 6; i++) ids.push((await post(taskId, `<p>c${i}</p>`)).data.response.id);
            expect((await list(taskId, owner, '?limit=2')).data.response.nextAfterId).toBeNull();

            const first = (await list(taskId, owner, `?limit=2&afterId=${ids[0]}`)).data.response;
            expect(first.items.map((c) => c.id)).toEqual(ids.slice(1, 3));
            expect(first.nextAfterId).toBe(ids[2]);

            const second = (await list(taskId, owner, `?limit=2&afterId=${first.nextAfterId}`)).data.response;
            expect(second.items.map((c) => c.id)).toEqual(ids.slice(3, 5));
            expect(second.nextAfterId).toBe(ids[4]);

            const last = (await list(taskId, owner, `?limit=2&afterId=${second.nextAfterId}`)).data.response;
            expect(last.items.map((c) => c.id)).toEqual(ids.slice(5));
            expect(last.nextAfterId).toBeNull();

            const beyond = (await list(taskId, owner, `?limit=2&afterId=${ids[5]}`)).data.response;
            expect(beyond.items).toEqual([]);
            expect(beyond.nextAfterId).toBeNull();
        });

        it('returns the page around a comment, with the way on in both directions', async () => {
            const taskId = await createTask('thread around');
            const ids: number[] = [];
            for (let i = 0; i < 9; i++) ids.push((await post(taskId, `<p>c${i}</p>`)).data.response.id);
            const reply = (await post(taskId, '<p>reply</p>', { parentId: ids[4] })).data.response;

            const middle = (await list(taskId, owner, `?limit=5&aroundId=${ids[4]}`)).data.response;
            expect(middle.items.map((c) => c.id)).toEqual(ids.slice(2, 7));
            expect(middle.nextBeforeId).toBe(ids[2]);
            expect(middle.nextAfterId).toBe(ids[6]);

            const byReply = (await list(taskId, owner, `?limit=5&aroundId=${reply.id}`)).data.response;
            expect(byReply.items.map((c) => c.id)).toEqual(ids.slice(2, 7));
            expect(byReply.items[2].replies.map((c) => c.id)).toEqual([reply.id]);

            const older = (await list(taskId, owner, `?limit=5&beforeId=${middle.nextBeforeId}`)).data.response;
            expect(older.items.map((c) => c.id)).toEqual(ids.slice(0, 2));
            expect(older.nextBeforeId).toBeNull();
            const newer = (await list(taskId, owner, `?limit=5&afterId=${middle.nextAfterId}`)).data.response;
            expect(newer.items.map((c) => c.id)).toEqual(ids.slice(7));
            expect(newer.nextAfterId).toBeNull();

            const atStart = (await list(taskId, owner, `?limit=5&aroundId=${ids[0]}`)).data.response;
            expect(atStart.items.map((c) => c.id)).toEqual(ids.slice(0, 3));
            expect(atStart.nextBeforeId).toBeNull();
            expect(atStart.nextAfterId).toBe(ids[2]);

            const atEnd = (await list(taskId, owner, `?limit=5&aroundId=${ids[8]}`)).data.response;
            expect(atEnd.items.map((c) => c.id)).toEqual(ids.slice(6));
            expect(atEnd.nextBeforeId).toBe(ids[6]);
            expect(atEnd.nextAfterId).toBeNull();
        });

        it('refuses a page around a comment of another task, a deleted one, and mixed directions', async () => {
            const taskId = await createTask('thread around refusals');
            const otherTaskId = await createTask('thread around other');
            const here = (await post(taskId, '<p>here</p>')).data.response;
            const elsewhere = (await post(otherTaskId, '<p>elsewhere</p>')).data.response;
            const gone = (await post(taskId, '<p>gone</p>')).data.response;
            const goneReply = (await post(taskId, '<p>gone reply</p>', { parentId: here.id })).data.response;
            expect((await api.delete(`/module/comments/${gone.id}`, owner)).status).toBe(200);
            expect((await api.delete(`/module/comments/${goneReply.id}`, owner)).status).toBe(200);

            expect((await list(taskId, owner, `?aroundId=${elsewhere.id}`)).status).toBe(404);
            expect((await list(taskId, owner, `?aroundId=${gone.id}`)).status).toBe(404);
            expect((await list(taskId, owner, `?aroundId=${goneReply.id}`)).status).toBe(404);
            expect((await list(taskId, owner, '?aroundId=2147483000')).status).toBe(404);
            expect((await list(taskId, owner, '?aroundId=abc')).status).toBe(400);
            expect((await list(taskId, owner, `?aroundId=${here.id}&beforeId=${here.id}`)).status).toBe(400);
            expect((await list(taskId, owner, `?afterId=${here.id}&beforeId=${here.id}`)).status).toBe(400);
        });

        it('refuses a reply to a reply and a reply to a comment of another task', async () => {
            const taskId = await createTask('thread depth');
            const otherTaskId = await createTask('thread depth other');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            const reply = (await post(taskId, '<p>reply</p>', { parentId: root.id })).data.response;

            expect((await post(taskId, '<p>too deep</p>', { parentId: reply.id })).status).toBe(400);
            expect((await post(otherTaskId, '<p>wrong task</p>', { parentId: root.id })).status).toBe(400);
            expect((await post(taskId, '<p>no parent</p>', { parentId: 2147483000 })).status).toBe(400);
        });

        it('stops accepting replies once a comment has 200 of them', async () => {
            const taskId = await createTask('thread full');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            await db()
                .insert(CommentsSchema)
                .values(Array.from({ length: 200 }, (_, i) => ({ taskId, authorId: ownerId, parentId: root.id, body: `<p>${i}</p>` })));

            const refused = await post(taskId, '<p>one too many</p>', { parentId: root.id });
            expect(refused.status).toBe(400);
            expect(refused.data).toContain('200');
            expect((await post(taskId, '<p>a new comment is fine</p>')).status).toBe(200);
        });

        it('returns one comment by id', async () => {
            const taskId = await createTask('thread get one');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            const reply = (await post(taskId, '<p>reply</p>', { parentId: root.id })).data.response;

            const one = await api.get<Wrapped<CommentDto>>(`/module/comments/${root.id}`, owner);
            expect(one.status).toBe(200);
            expect(one.data.response.replies.map((c) => c.id)).toEqual([reply.id]);
            expect((await api.get(`/module/comments/2147483000`, owner)).status).toBe(404);
        });
    });

    describe('editing and deleting', () => {
        it('lets the author edit and marks the comment as edited', async () => {
            const taskId = await createTask('edit own');
            const created = (await post(taskId, '<p>before</p>')).data.response;
            expect(created.editedAt).toBeNull();

            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${created.id}`, { body: '<p>after</p>' }, owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response.body).toBe('<p>after</p>');
            expect(edited.data.response.editedAt).not.toBeNull();
        });

        it('lets nobody edit a comment of someone else, not even the project owner', async () => {
            const taskId = await createTask('edit foreign');
            const writer = await addMember('writer', [...WRITER, COMMENT_CAN_MANAGE]);
            const byWriter = (await post(taskId, '<p>mine</p>', { auth: writer.auth })).data.response;
            const byOwner = (await post(taskId, '<p>owner</p>')).data.response;

            expect((await api.patch(`/module/comments/${byWriter.id}`, { body: '<p>hacked</p>' }, owner)).status).toBe(403);
            expect((await api.patch(`/module/comments/${byOwner.id}`, { body: '<p>hacked</p>' }, writer.auth)).status).toBe(403);
            const page = (await list(taskId)).data.response;
            expect(page.items.map((c) => c.body)).toEqual(['<p>mine</p>', '<p>owner</p>']);
        });

        it('removes a deleted comment without replies from the thread', async () => {
            const taskId = await createTask('delete leaf');
            const created = (await post(taskId, '<p>gone</p>')).data.response;

            expect((await api.delete(`/module/comments/${created.id}`, owner)).status).toBe(200);
            expect((await list(taskId)).data.response.items).toEqual([]);
            expect((await api.get(`/module/comments/${created.id}`, owner)).status).toBe(404);
            expect((await api.delete(`/module/comments/${created.id}`, owner)).status).toBe(404);
            expect((await api.patch(`/module/comments/${created.id}`, { body: '<p>back</p>' }, owner)).status).toBe(404);
        });

        it('keeps a deleted comment with replies as an empty placeholder', async () => {
            const taskId = await createTask('delete root');
            const fileId = await upload('placeholder.txt');
            const root = (await post(taskId, '<p>secret text</p>', { fileIds: [fileId] })).data.response;
            const reply = (await post(taskId, '<p>reply</p>', { parentId: root.id })).data.response;

            expect((await api.delete(`/module/comments/${root.id}`, owner)).status).toBe(200);

            const [placeholder] = (await list(taskId)).data.response.items;
            expect(placeholder).toMatchObject({ id: root.id, deleted: true, body: '', author: null, files: [], editedAt: null });
            expect(placeholder.replies.map((c) => c.id)).toEqual([reply.id]);
            const [stored] = await db().select().from(CommentsSchema).where(eq(CommentsSchema.id, root.id));
            expect(stored.body).toBe('');
            expect(await db().select().from(CommentFilesSchema).where(eq(CommentFilesSchema.commentId, root.id))).toEqual([]);

            expect((await api.delete(`/module/comments/${reply.id}`, owner)).status).toBe(200);
            expect((await list(taskId)).data.response.items).toEqual([]);
        });

        it('needs comment_can_manage to delete a comment of someone else', async () => {
            const taskId = await createTask('delete foreign');
            const writer = await addMember('writer', WRITER);
            const moderator = await addMember('moderator', [...READER, COMMENT_CAN_MANAGE]);
            const first = (await post(taskId, '<p>one</p>')).data.response;
            const second = (await post(taskId, '<p>two</p>')).data.response;

            expect((await api.delete(`/module/comments/${first.id}`, writer.auth)).status).toBe(403);
            expect((await api.delete(`/module/comments/${first.id}`, moderator.auth)).status).toBe(200);

            const own = (await post(taskId, '<p>writer</p>', { auth: writer.auth })).data.response;
            expect((await api.delete(`/module/comments/${own.id}`, writer.auth)).status).toBe(200);
            expect((await list(taskId)).data.response.items.map((c) => c.id)).toEqual([second.id]);
        });
    });

    describe('access', () => {
        it('gives each comment permission only what it names', async () => {
            const taskId = await createTask('access matrix');
            const comment = (await post(taskId, '<p>visible</p>')).data.response;
            const reader = await addMember('reader', READER);
            const managerOnly = await addMember('manager-only', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_MANAGE]);
            const adderOnly = await addMember('adder-only', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const noContent = await addMember('no-content', [COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE]);

            expect((await list(taskId, reader.auth)).status).toBe(200);
            expect((await post(taskId, '<p>no</p>', { auth: reader.auth })).status).toBe(403);
            expect((await api.get(`/module/comments/task/${taskId}/mentionable`, reader.auth)).status).toBe(403);

            expect((await list(taskId, managerOnly.auth)).status).toBe(403);
            expect((await api.get(`/module/comments/${comment.id}`, managerOnly.auth)).status).toBe(403);
            expect((await api.get(`/module/comments/task/${taskId}/state`, managerOnly.auth)).status).toBe(403);
            expect((await post(taskId, '<p>no</p>', { auth: managerOnly.auth })).status).toBe(403);

            expect((await list(taskId, adderOnly.auth)).status).toBe(403);
            expect((await api.get(`/module/comments/task/${taskId}/mentionable`, adderOnly.auth)).status).toBe(403);
            const written = await post(taskId, '<p>yes</p>', { auth: adderOnly.auth });
            expect(written.status).toBe(200);
            await post(taskId, '<p>an answer the writer may not read</p>', { parentId: written.data.response.id });
            const rewritten = await api.patch<Wrapped<CommentDto>>(`/module/comments/${written.data.response.id}`, { body: '<p>yes!</p>' }, adderOnly.auth);
            expect(rewritten.status).toBe(200);
            expect(rewritten.data.response.replies).toEqual([]);

            expect((await list(taskId, noContent.auth)).status).toBe(404);
            expect((await post(taskId, '<p>no</p>', { auth: noContent.auth })).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, noContent.auth)).status).toBe(404);
        });

        it('answers a user outside the project as if the task did not exist', async () => {
            const taskId = await createTask('access outsider');
            const comment = (await post(taskId, '<p>private</p>')).data.response;
            const outsider = await createUser('outsider');

            expect((await list(taskId, outsider.auth)).status).toBe(404);
            expect((await api.get(`/module/comments/${comment.id}`, outsider.auth)).status).toBe(404);
            expect((await post(taskId, '<p>x</p>', { auth: outsider.auth })).status).toBe(404);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>x</p>' }, outsider.auth)).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, outsider.auth)).status).toBe(404);
            expect((await api.put(`/module/comments/task/${taskId}/state`, { read: true }, outsider.auth)).status).toBe(404);
        });

        it('answers 404 for a task or comment that does not exist and 401 without a session', async () => {
            expect((await list(2147483000)).status).toBe(404);
            expect((await api.get('/module/comments/2147483000', owner)).status).toBe(404);
            expect((await api.get('/module/comments/config')).status).toBe(401);
            expect((await api.get('/module/comments/task/1')).status).toBe(401);
        });

        it('limits an API token to the comment permissions in its scope', async () => {
            const taskId = await createTask('access token');
            const comment = (await post(taskId, '<p>for tokens</p>')).data.response;

            const noComments = await issueToken([COMPONENT_CAN_WATCH_CONTENT]);
            expect((await list(taskId, noComments)).status).toBe(403);
            expect((await api.get(`/module/comments/${comment.id}`, noComments)).status).toBe(403);

            const readOnly = await issueToken(READER);
            expect((await list(taskId, readOnly)).status).toBe(200);
            expect((await post(taskId, '<p>x</p>', { auth: readOnly })).status).toBe(403);

            const otherProject = await issueToken(WRITER, [otherGoalId]);
            expect((await list(taskId, otherProject)).status).toBe(404);
            expect((await post(taskId, '<p>x</p>', { auth: otherProject })).status).toBe(404);

            const writer = await issueToken(WRITER);
            expect((await post(taskId, '<p>by token</p>', { auth: writer })).status).toBe(200);
        });
    });

    describe('body', () => {
        it('stores the body without scripts, handlers and unsafe links', async () => {
            const taskId = await createTask('body sanitize');
            const dirty =
                '<p onclick="x()">hello<script>alert(1)</script><img src="x" onerror="alert(1)"> <a href="javascript:alert(1)">bad</a> <a href="https://ok.test">good</a></p><iframe src="https://evil.test"></iframe>';
            const created = await post(taskId, dirty);
            expect(created.status).toBe(200);

            const [stored] = await db().select().from(CommentsSchema).where(eq(CommentsSchema.id, created.data.response.id));
            for (const forbidden of ['<script', 'onclick', 'onerror', 'javascript:', '<img', '<iframe']) expect(stored.body).not.toContain(forbidden);
            expect(stored.body).toContain('<a href="https://ok.test" target="_blank" rel="noopener noreferrer nofollow">good</a>');
        });

        it('refuses an empty comment and one longer than the limit, counted on the text', async () => {
            const taskId = await createTask('body length');
            expect((await post(taskId, '<p>   </p>')).status).toBe(400);
            expect((await post(taskId, '')).status).toBe(400);
            expect((await api.post(`/module/comments/task/${taskId}`, {}, owner)).status).toBe(400);

            const tooLong = await post(taskId, `<p>${'a'.repeat(5001)}</p>`);
            expect(tooLong.status).toBe(400);
            expect(tooLong.data).toContain('5000');
            expect((await post(taskId, `<p><strong>${'a'.repeat(5000)}</strong></p>`)).status).toBe(200);
        });

        it('refuses a comment whose markup far outweighs its text', async () => {
            const taskId = await createTask('body markup');
            const started = performance.now();
            const padded = await post(taskId, `<p>x</p>${'<p><strong></strong></p>'.repeat(4000)}`);
            expect(padded.status).toBe(400);
            const edited = (await post(taskId, '<p>short</p>')).data.response;
            expect((await api.patch(`/module/comments/${edited.id}`, { body: `${'<p>   </p> '.repeat(9000)}x` }, owner)).status).toBe(400);
            expect(performance.now() - started).toBeLessThan(1500);
            await api.delete(`/module/comments/${edited.id}`, owner);
            expect((await list(taskId)).data.response.items).toEqual([]);
        });

        it('follows COMMENTS_MAX_BODY_LENGTH and reports it in the config', async () => {
            const taskId = await createTask('body length env');
            process.env.COMMENTS_MAX_BODY_LENGTH = '10';
            process.env.COMMENTS_MAX_FILES = '2';

            const config = await api.get<Wrapped<CommentsConfigDto>>('/module/comments/config', owner);
            expect(config.data.response).toEqual({ maxBodyLength: 10, maxFiles: 2 });
            expect((await post(taskId, '<p>12345678901</p>')).status).toBe(400);
            expect((await post(taskId, '<p>1234567890</p>')).status).toBe(200);

            const edited = (await post(taskId, '<p>short</p>')).data.response;
            expect((await api.patch(`/module/comments/${edited.id}`, { body: '<p>12345678901</p>' }, owner)).status).toBe(400);
        });

        it('stops a user who posts faster than the rate limit', async () => {
            const taskId = await createTask('rate limit');
            const writer = await addMember('fast', WRITER);
            process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '2';

            expect((await post(taskId, '<p>1</p>', { auth: writer.auth })).status).toBe(200);
            expect((await post(taskId, '<p>2</p>', { auth: writer.auth })).status).toBe(200);
            expect((await post(taskId, '<p>3</p>', { auth: writer.auth })).status).toBe(429);
        });
    });

    describe('files', () => {
        it('attaches project files up to the limit and returns them with the comment', async () => {
            const taskId = await createTask('files limit');
            const fileIds: string[] = [];
            for (let i = 0; i < 6; i++) fileIds.push(await upload(`limit-${i}.txt`));

            const tooMany = await post(taskId, '<p>six</p>', { fileIds });
            expect(tooMany.status).toBe(400);
            expect(tooMany.data).toContain('5');

            const created = await post(taskId, '', { fileIds: fileIds.slice(0, 5) });
            expect(created.status).toBe(200);
            expect(created.data.response.files.map((f) => f.id).sort()).toEqual(fileIds.slice(0, 5).sort());

            const edited = await api.patch(`/module/comments/${created.data.response.id}`, { body: '', fileIds }, owner);
            expect(edited.status).toBe(400);
            const trimmed = await api.patch<Wrapped<CommentDto>>(`/module/comments/${created.data.response.id}`, { body: '<p>one</p>', fileIds: [fileIds[5]] }, owner);
            expect(trimmed.status).toBe(200);
            expect(trimmed.data.response.files.map((f) => f.id)).toEqual([fileIds[5]]);
        });

        it('follows COMMENTS_MAX_FILES', async () => {
            const taskId = await createTask('files env');
            const fileIds = [await upload('env-0.txt'), await upload('env-1.txt'), await upload('env-2.txt')];
            process.env.COMMENTS_MAX_FILES = '2';

            expect((await post(taskId, '<p>three</p>', { fileIds })).status).toBe(400);
            expect((await post(taskId, '<p>two</p>', { fileIds: fileIds.slice(0, 2) })).status).toBe(200);
        });

        it('refuses a file of another project and an unknown file', async () => {
            const taskId = await createTask('files foreign');
            const foreign = await upload('foreign.txt', otherGoalId);

            expect((await post(taskId, '<p>x</p>', { fileIds: [foreign] })).status).toBe(400);
            expect((await post(taskId, '<p>x</p>', { fileIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
            expect((await post(taskId, '<p>x</p>', { fileIds: ['not-a-uuid'] })).status).toBe(400);
        });

        it('needs file_can_view to attach files and to see them', async () => {
            const taskId = await createTask('files permission');
            const fileId = await upload('gated.txt');
            const withoutFiles = await addMember('no-files', WRITER);
            const withFiles = await addMember('with-files', [...WRITER, FILE_CAN_VIEW]);
            const created = (await post(taskId, '<p>with file</p>', { fileIds: [fileId] })).data.response;

            expect((await post(taskId, '<p>x</p>', { fileIds: [fileId], auth: withoutFiles.auth })).status).toBe(403);
            const hidden = (await list(taskId, withoutFiles.auth)).data.response.items.find((c) => c.id === created.id);
            expect(hidden?.files).toEqual([]);

            expect((await post(taskId, '<p>ok</p>', { fileIds: [fileId], auth: withFiles.auth })).status).toBe(200);
            const shown = (await list(taskId, withFiles.auth)).data.response.items.find((c) => c.id === created.id);
            expect(shown?.files.map((f) => f.id)).toEqual([fileId]);
        });
    });

    describe('mentions', () => {
        it('offers the people who can read the comments of the task', async () => {
            const taskId = await createTask('mention list');
            const reader = await addMember('listed', READER);
            const blind = await addMember('not-listed', [COMPONENT_CAN_WATCH_CONTENT]);

            const response = await api.get<Wrapped<CommentMentionableDto[]>>(`/module/comments/task/${taskId}/mentionable`, owner);
            expect(response.status).toBe(200);
            const ids = response.data.response.map((u) => u.userId);
            expect(ids).toContain(ownerId);
            expect(ids).toContain(reader.id);
            expect(ids).not.toContain(blind.id);
            expect(response.data.response.find((u) => u.userId === reader.id)?.name).toBe(reader.email);
        });

        it('notifies the mentioned user and writes their real name into the comment', async () => {
            const taskId = await createTask('mention notify');
            const reader = await addMember('mentioned', READER);

            const created = (await post(taskId, `<p>ping ${mention(reader, 'The Boss')}</p>`)).data.response;
            expect(created.body).toContain(`data-label="${reader.email}"`);
            expect(created.body).toContain(`@${reader.email}</span>`);
            expect(created.body).not.toContain('The Boss');

            const notifications = await notificationsOf(created.id, 1);
            expect(notifications).toEqual([{ userId: reader.id, type: 'mention', taskId }]);
        });

        it('ignores a mention of someone who cannot read the comments', async () => {
            const taskId = await createTask('mention stranger');
            const stranger = await createUser('stranger');
            const blind = await addMember('blind', [COMPONENT_CAN_WATCH_CONTENT]);

            const created = (await post(taskId, `<p>hi ${mention(stranger, 'stranger')} and ${mention(blind, 'blind')}</p>`)).data.response;
            expect(created.body).toBe('<p>hi @stranger and @blind</p>');
            expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, created.id))).toEqual([]);
            expect(await notificationsOf(created.id, 0)).toEqual([]);
        });

        it('notifies only the newly mentioned user when a comment is edited', async () => {
            const taskId = await createTask('mention edit');
            const first = await addMember('first', READER);
            const second = await addMember('second', READER);

            const created = (await post(taskId, `<p>${mention(first)}</p>`)).data.response;
            expect(await notificationsOf(created.id, 1)).toHaveLength(1);

            const edited = await api.patch(`/module/comments/${created.id}`, { body: `<p>${mention(first)} ${mention(second)}</p>` }, owner);
            expect(edited.status).toBe(200);

            const notifications = await notificationsOf(created.id, 2);
            expect(notifications.map((n) => n.userId).sort()).toEqual([first.id, second.id].sort());
            expect(notifications.filter((n) => n.userId === first.id)).toHaveLength(1);
        });

        it('does not notify again when a mention is removed and put back', async () => {
            const taskId = await createTask('mention repeat');
            const reader = await addMember('repeat', READER);
            const created = (await post(taskId, `<p>${mention(reader)}</p>`)).data.response;
            expect(await notificationsOf(created.id, 1)).toHaveLength(1);

            expect((await api.patch(`/module/comments/${created.id}`, { body: '<p>without</p>' }, owner)).status).toBe(200);
            expect((await api.patch(`/module/comments/${created.id}`, { body: `<p>${mention(reader)} again</p>` }, owner)).status).toBe(200);
            await new Promise((resolve) => setTimeout(resolve, 400));
            expect(await notificationsOf(created.id, 1)).toHaveLength(1);
        });

        it('lets two people mention each other at the same moment', async () => {
            const taskId = await createTask('mention each other');
            const other = await addMember('mutual', WRITER);
            const [ownerRow] = await db().select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.id, ownerId));

            const responses = await Promise.all(
                Array.from({ length: 12 }, (_, i) =>
                    i % 2 === 0
                        ? post(taskId, `<p>${mention(other)} ${i}</p>`)
                        : post(taskId, `<p>${mention(ownerRow)} ${i}</p>`, { auth: other.auth })
                )
            );
            expect(responses.map((response) => response.status)).toEqual(Array(12).fill(200));
        });

        it('does not notify the author who mentions themselves', async () => {
            const taskId = await createTask('mention self');
            const created = (await post(taskId, `<p>${mention({ id: ownerId })}</p>`)).data.response;
            expect(await notificationsOf(created.id, 0)).toEqual([]);
        });
    });

    describe('following and notifications', () => {
        it('notifies the creator, the assignees and earlier commenters, but not the author', async () => {
            const assignee = await addMember('assignee', READER);
            const commenter = await addMember('commenter', WRITER);
            const bystander = await addMember('bystander', READER);
            const taskId = await createTask('follow audience');
            await db().insert(TasksAssigneeSchema).values({ taskId, collabUserId: assignee.collabId });

            const first = (await post(taskId, '<p>from commenter</p>', { auth: commenter.auth })).data.response;
            const firstRecipients = (await notificationsOf(first.id, 2)).map((n) => n.userId).sort();
            expect(firstRecipients).toEqual([ownerId, assignee.id].sort());

            const second = (await post(taskId, '<p>from owner</p>')).data.response;
            const notifications = await notificationsOf(second.id, 2);
            expect(notifications.map((n) => n.userId).sort()).toEqual([assignee.id, commenter.id].sort());
            expect(notifications.every((n) => n.type === 'comment' && n.taskId === taskId)).toBe(true);
            expect(notifications.map((n) => n.userId)).not.toContain(bystander.id);
        });

        it('sends one notification, as a mention, to a follower who is also mentioned', async () => {
            const assignee = await addMember('both', READER);
            const taskId = await createTask('follow and mention');
            await db().insert(TasksAssigneeSchema).values({ taskId, collabUserId: assignee.collabId });

            const created = (await post(taskId, `<p>${mention(assignee)}</p>`)).data.response;
            expect(await notificationsOf(created.id, 1)).toEqual([{ userId: assignee.id, type: 'mention', taskId }]);
        });

        it('keeps a user unfollowed after they are assigned or comment again, yet still delivers a mention', async () => {
            const member = await addMember('unfollower', WRITER);
            const taskId = await createTask('follow unfollow');
            await post(taskId, '<p>joins the thread</p>', { auth: member.auth });

            const unfollowed = await api.put<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, { following: false }, member.auth);
            expect(unfollowed.data.response.following).toBe(false);

            await db().insert(TasksAssigneeSchema).values({ taskId, collabUserId: member.collabId });
            await post(taskId, '<p>comments again</p>', { auth: member.auth });
            expect((await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, member.auth)).data.response.following).toBe(false);

            const plain = (await post(taskId, '<p>news</p>')).data.response;
            expect(await notificationsOf(plain.id, 0)).toEqual([]);

            const direct = (await post(taskId, `<p>${mention(member)}</p>`)).data.response;
            expect(await notificationsOf(direct.id, 1)).toEqual([{ userId: member.id, type: 'mention', taskId }]);
            expect((await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, member.auth)).data.response.following).toBe(false);
        });

        it('follows by default for the creator and an assignee only, and lets anyone follow', async () => {
            const assignee = await addMember('default-assignee', READER);
            const reader = await addMember('default-reader', READER);
            const taskId = await createTask('follow default');
            await db().insert(TasksAssigneeSchema).values({ taskId, collabUserId: assignee.collabId });
            const state = async (auth: Auth) => (await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, auth)).data.response;

            expect((await state(owner)).following).toBe(true);
            expect((await state(assignee.auth)).following).toBe(true);
            expect((await state(reader.auth)).following).toBe(false);

            await api.put(`/module/comments/task/${taskId}/state`, { following: true }, reader.auth);
            expect((await state(reader.auth)).following).toBe(true);
            const created = (await post(taskId, '<p>for followers</p>')).data.response;
            expect((await notificationsOf(created.id, 2)).map((n) => n.userId).sort()).toEqual([assignee.id, reader.id].sort());
        });

        it('marks the thread as read without making the reader a follower', async () => {
            const reader = await addMember('reader-only', READER);
            const taskId = await createTask('read state');
            const first = (await post(taskId, '<p>one</p>')).data.response;
            const second = (await post(taskId, '<p>two</p>')).data.response;

            const before = (await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, reader.auth)).data.response;
            expect(before).toEqual({ following: false, lastReadCommentId: null });

            const after = await api.put<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, { read: true }, reader.auth);
            expect(after.data.response).toEqual({ following: false, lastReadCommentId: second.id });
            expect(second.id).toBeGreaterThan(first.id);

            const third = (await post(taskId, '<p>three</p>')).data.response;
            expect(await notificationsOf(third.id, 0)).toEqual([]);
        });

        it('stops notifying a follower who lost the right to read comments', async () => {
            const member = await addMember('revoked', WRITER);
            const taskId = await createTask('follow revoked');
            await post(taskId, '<p>follows now</p>', { auth: member.auth });

            await togglePermission(member.roleId, COMMENT_CAN_VIEW);
            const created = (await post(taskId, `<p>quiet ${mention(member)}</p>`)).data.response;
            expect(created.body).not.toContain('data-type="mention"');
            expect(await notificationsOf(created.id, 0)).toEqual([]);
        });

        it('removes the notifications of a deleted comment', async () => {
            const reader = await addMember('cleanup', READER);
            const taskId = await createTask('notification cleanup');
            const created = (await post(taskId, `<p>${mention(reader)}</p>`)).data.response;
            expect(await notificationsOf(created.id, 1)).toHaveLength(1);

            await api.delete(`/module/comments/${created.id}`, owner);
            expect(await notificationsOf(created.id, 0)).toEqual([]);
        });
    });

    describe('pinning', () => {
        const pin = (commentId: number, pinned: boolean, auth = owner) =>
            api.put<Wrapped<{ commentId: number; pinnedAt: string | null }>>(`/module/comments/${commentId}/pin`, { pinned }, auth);
        const pinnedOf = (taskId: number, auth = owner) => api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/pinned`, auth);

        it('pins a comment and a reply, lists the latest pinned first and unpins', async () => {
            const taskId = await createTask('pin');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            const reply = (await post(taskId, '<p>reply</p>', { parentId: root.id })).data.response;
            expect(root.pinnedAt).toBeNull();

            const first = await pin(root.id, true);
            expect(first.status).toBe(200);
            expect(first.data.response.pinnedAt).not.toBeNull();
            expect((await pin(reply.id, true)).status).toBe(200);

            const listed = (await pinnedOf(taskId)).data.response;
            expect(listed.map((c) => c.id)).toEqual([reply.id, root.id]);
            expect(listed[0]).toMatchObject({ parentId: root.id, body: '<p>reply</p>', replies: [] });

            const [inThread] = (await list(taskId)).data.response.items;
            expect(inThread.pinnedAt).toBe(first.data.response.pinnedAt);
            expect(inThread.replies[0].pinnedAt).not.toBeNull();

            const again = await pin(root.id, true);
            expect(again.data.response.pinnedAt).toBe(first.data.response.pinnedAt);

            expect((await pin(root.id, false)).data.response.pinnedAt).toBeNull();
            expect((await pinnedOf(taskId)).data.response.map((c) => c.id)).toEqual([reply.id]);
        });

        it('lets a writer pin a comment of someone else, but not a reader or a moderator who cannot write', async () => {
            const taskId = await createTask('pin access');
            const writer = await addMember('pinner', WRITER);
            const reader = await addMember('pin-reader', READER);
            const moderator = await addMember('pin-moderator', [...READER, COMMENT_CAN_MANAGE]);
            const blind = await addMember('pin-blind', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const outsider = await createUser('pin-outsider');
            const created = (await post(taskId, '<p>decision</p>')).data.response;

            expect((await pin(created.id, true, reader.auth)).status).toBe(403);
            expect((await pin(created.id, true, moderator.auth)).status).toBe(403);
            expect((await pin(created.id, true, blind.auth)).status).toBe(403);
            expect((await pin(created.id, true, outsider.auth)).status).toBe(404);
            expect((await pin(created.id, true, writer.auth)).status).toBe(200);

            expect((await pinnedOf(taskId, reader.auth)).data.response.map((c) => c.id)).toEqual([created.id]);
            expect((await pinnedOf(taskId, blind.auth)).status).toBe(403);
            expect((await pinnedOf(taskId, outsider.auth)).status).toBe(404);
        });

        it('refuses a malformed request, an unknown comment and a deleted one', async () => {
            const taskId = await createTask('pin invalid');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            await post(taskId, '<p>reply</p>', { parentId: root.id });

            expect((await api.put(`/module/comments/${root.id}/pin`, {}, owner)).status).toBe(400);
            expect((await api.put(`/module/comments/${root.id}/pin`, { pinned: 'yes' }, owner)).status).toBe(400);
            expect((await pin(2147483000, true)).status).toBe(404);

            await api.delete(`/module/comments/${root.id}`, owner);
            expect((await pin(root.id, true)).status).toBe(404);
        });

        it('unpins a comment when it is deleted', async () => {
            const taskId = await createTask('pin delete');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            await post(taskId, '<p>reply</p>', { parentId: root.id });
            await pin(root.id, true);

            await api.delete(`/module/comments/${root.id}`, owner);

            expect((await pinnedOf(taskId)).data.response).toEqual([]);
            const [placeholder] = (await list(taskId)).data.response.items;
            expect(placeholder).toMatchObject({ id: root.id, deleted: true, pinnedAt: null });
        });

        it('keeps at most 20 pinned comments in a task', async () => {
            const taskId = await createTask('pin limit');
            const ids: number[] = [];
            for (let i = 0; i < 21; i++) ids.push((await post(taskId, `<p>c${i}</p>`)).data.response.id);
            for (const id of ids.slice(0, 20)) expect((await pin(id, true)).status).toBe(200);

            const over = await pin(ids[20], true);
            expect(over.status).toBe(400);
            expect(over.data).toContain('20');

            await pin(ids[0], false);
            expect((await pin(ids[20], true)).status).toBe(200);
            expect((await pinnedOf(taskId)).data.response).toHaveLength(20);
        });

        it('limits an API token to the comment permissions in its scope', async () => {
            const taskId = await createTask('pin token');
            const created = (await post(taskId, '<p>root</p>')).data.response;
            const readOnly = await issueToken(READER);
            const writing = await issueToken(WRITER);

            expect((await pin(created.id, true, readOnly)).status).toBe(403);
            expect((await pin(created.id, true, writing)).status).toBe(200);
            expect((await pinnedOf(taskId, readOnly)).data.response.map((c) => c.id)).toEqual([created.id]);
        });
    });

    describe('decisions', () => {
        const pin = (commentId: number, pinned: boolean, auth = owner) => api.put(`/module/comments/${commentId}/pin`, { pinned }, auth);
        const decide = (commentId: number, decided: boolean, auth = owner) =>
            api.put<Wrapped<{ commentId: number; decidedAt: string | null }>>(`/module/comments/${commentId}/decision`, { decided }, auth);
        const decisionsOf = (taskId: number, auth = owner) => api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/decisions`, auth);
        const pinnedOf = (taskId: number) => api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/pinned`, owner);

        it('marks a comment and a reply as decisions, lists the latest first and unmarks', async () => {
            const taskId = await createTask('decision');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            const reply = (await post(taskId, '<p>reply</p>', { parentId: root.id })).data.response;
            expect(root.decidedAt).toBeNull();

            const first = await decide(root.id, true);
            expect(first.status).toBe(200);
            expect(first.data.response.decidedAt).not.toBeNull();
            expect((await decide(reply.id, true)).status).toBe(200);

            const listed = (await decisionsOf(taskId)).data.response;
            expect(listed.map((c) => c.id)).toEqual([reply.id, root.id]);
            expect(listed[0]).toMatchObject({ parentId: root.id, body: '<p>reply</p>', replies: [] });

            const [inThread] = (await list(taskId)).data.response.items;
            expect(inThread.decidedAt).toBe(first.data.response.decidedAt);
            expect(inThread.replies[0].decidedAt).not.toBeNull();

            const again = await decide(root.id, true);
            expect(again.data.response.decidedAt).toBe(first.data.response.decidedAt);

            expect((await decide(root.id, false)).data.response.decidedAt).toBeNull();
            expect((await decisionsOf(taskId)).data.response.map((c) => c.id)).toEqual([reply.id]);
        });

        it('keeps decisions and pins apart: one does not set, clear or count towards the other', async () => {
            const taskId = await createTask('decision vs pin');
            const both = (await post(taskId, '<p>both</p>')).data.response;
            const onlyPinned = (await post(taskId, '<p>pinned</p>')).data.response;
            const onlyDecided = (await post(taskId, '<p>decided</p>')).data.response;

            await pin(both.id, true);
            await pin(onlyPinned.id, true);
            await decide(both.id, true);
            await decide(onlyDecided.id, true);

            expect((await pinnedOf(taskId)).data.response.map((c) => c.id).sort()).toEqual([both.id, onlyPinned.id].sort());
            expect((await decisionsOf(taskId)).data.response.map((c) => c.id).sort()).toEqual([both.id, onlyDecided.id].sort());

            await pin(both.id, false);
            const items = (await list(taskId)).data.response.items;
            expect(items.find((c) => c.id === both.id)).toMatchObject({ pinnedAt: null });
            expect(items.find((c) => c.id === both.id)?.decidedAt).not.toBeNull();
            expect(items.find((c) => c.id === onlyPinned.id)?.decidedAt).toBeNull();
            expect(items.find((c) => c.id === onlyDecided.id)?.pinnedAt).toBeNull();
        });

        it('lets a writer mark a comment of someone else, but not a reader or a moderator who cannot write', async () => {
            const taskId = await createTask('decision access');
            const writer = await addMember('decider', WRITER);
            const reader = await addMember('decision-reader', READER);
            const moderator = await addMember('decision-moderator', [...READER, COMMENT_CAN_MANAGE]);
            const blind = await addMember('decision-blind', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const outsider = await createUser('decision-outsider');
            const created = (await post(taskId, '<p>decision</p>')).data.response;

            expect((await decide(created.id, true, reader.auth)).status).toBe(403);
            expect((await decide(created.id, true, moderator.auth)).status).toBe(403);
            expect((await decide(created.id, true, blind.auth)).status).toBe(403);
            expect((await decide(created.id, true, outsider.auth)).status).toBe(404);
            expect((await decide(created.id, true, writer.auth)).status).toBe(200);

            expect((await decisionsOf(taskId, reader.auth)).data.response.map((c) => c.id)).toEqual([created.id]);
            expect((await decisionsOf(taskId, blind.auth)).status).toBe(403);
            expect((await decisionsOf(taskId, outsider.auth)).status).toBe(404);
        });

        it('refuses a malformed request, an unknown comment and a deleted one', async () => {
            const taskId = await createTask('decision invalid');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            await post(taskId, '<p>reply</p>', { parentId: root.id });

            expect((await api.put(`/module/comments/${root.id}/decision`, {}, owner)).status).toBe(400);
            expect((await api.put(`/module/comments/${root.id}/decision`, { decided: 'yes' }, owner)).status).toBe(400);
            expect((await api.put(`/module/comments/${root.id}/decision`, { pinned: true }, owner)).status).toBe(400);
            expect((await decide(2147483000, true)).status).toBe(404);

            await api.delete(`/module/comments/${root.id}`, owner);
            expect((await decide(root.id, true)).status).toBe(404);
        });

        it('unmarks a decision when the comment is deleted', async () => {
            const taskId = await createTask('decision delete');
            const root = (await post(taskId, '<p>root</p>')).data.response;
            await post(taskId, '<p>reply</p>', { parentId: root.id });
            await decide(root.id, true);

            await api.delete(`/module/comments/${root.id}`, owner);

            expect((await decisionsOf(taskId)).data.response).toEqual([]);
            const [placeholder] = (await list(taskId)).data.response.items;
            expect(placeholder).toMatchObject({ id: root.id, deleted: true, decidedAt: null });
        });

        it('keeps at most 20 decisions in a task, whatever is pinned', async () => {
            const taskId = await createTask('decision limit');
            const ids: number[] = [];
            for (let i = 0; i < 21; i++) ids.push((await post(taskId, `<p>c${i}</p>`)).data.response.id);
            for (const id of ids.slice(0, 20)) expect((await pin(id, true)).status).toBe(200);
            for (const id of ids.slice(0, 20)) expect((await decide(id, true)).status).toBe(200);

            const over = await decide(ids[20], true);
            expect(over.status).toBe(400);
            expect(over.data).toContain('20');

            await decide(ids[0], false);
            expect((await decide(ids[20], true)).status).toBe(200);
            expect((await decisionsOf(taskId)).data.response).toHaveLength(20);
        });

        it('notifies the followers of the task once, but not the one who marked it or someone who unfollowed', async () => {
            const marker = await addMember('decision-marker', WRITER);
            const follower = await addMember('decision-follower', WRITER);
            const unfollowed = await addMember('decision-unfollowed', WRITER);
            const bystander = await addMember('decision-bystander', READER);
            const taskId = await createTask('decision notify');
            await post(taskId, '<p>I follow now</p>', { auth: follower.auth });
            await post(taskId, '<p>me too, for a moment</p>', { auth: unfollowed.auth });
            await api.put(`/module/comments/task/${taskId}/state`, { following: false }, unfollowed.auth);
            const target = (await post(taskId, '<p>we ship on Friday</p>', { auth: marker.auth })).data.response;
            const decisionsFor = async (expected: number) => (await notificationsOf(target.id, expected)).filter((row) => row.type === 'decision');
            const others = (await notificationsOf(target.id, 2)).length;

            expect((await decide(target.id, true, marker.auth)).status).toBe(200);
            const sent = await decisionsFor(others + 2);
            expect(sent.map((row) => row.userId).sort()).toEqual([ownerId, follower.id].sort());
            expect(sent.every((row) => row.taskId === taskId)).toBe(true);
            expect(sent.map((row) => row.userId)).not.toContain(bystander.id);

            await decide(target.id, false, marker.auth);
            await decide(target.id, true, marker.auth);
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(await decisionsFor(others + 2)).toHaveLength(2);
        });

        it('limits an API token to the comment permissions in its scope', async () => {
            const taskId = await createTask('decision token');
            const created = (await post(taskId, '<p>root</p>')).data.response;
            const readOnly = await issueToken(READER);
            const writing = await issueToken(WRITER);

            expect((await decide(created.id, true, readOnly)).status).toBe(403);
            expect((await decide(created.id, true, writing)).status).toBe(200);
            expect((await decisionsOf(taskId, readOnly)).data.response.map((c) => c.id)).toEqual([created.id]);
        });
    });

    describe('task search by decisions', () => {
        type Found = { id: number; complete: boolean; decisions: { commentId: number; text: string }[]; decisionsTotal: number };
        const decide = (commentId: number, decided: boolean) => api.put(`/module/comments/${commentId}/decision`, { decided }, owner);
        const search = async (description: string, extra: { completed?: boolean; auth?: Auth } = {}) => {
            const response = await api.get<Wrapped<Found[]>>('/module/about/search-task', {
                ...(extra.auth ?? owner),
                params: { description, ...(extra.completed === undefined ? {} : { includeCompleted: extra.completed ? '1' : '0' }) },
            });
            expect(response.status).toBe(200);
            return response.data.response;
        };
        const word = (label: string) => `${label}${RUN}${++memberSeq}`;

        it('returns completed tasks only when asked, after the open ones', async () => {
            const marker = word('closed');
            const done = await createTask(`${marker} done`);
            const open = await createTask(`${marker} open`);
            expect((await api.patch('/module/tasks', { id: done, complete: true }, owner)).status).toBe(200);

            expect((await search(marker)).map((task) => task.id)).toEqual([open]);
            expect((await search(marker, { completed: false })).map((task) => task.id)).toEqual([open]);
            const all = await search(marker, { completed: true });
            expect(all.map((task) => task.id)).toEqual([open, done]);
            expect(all[1].complete).toBe(true);
            expect((await api.get('/module/about/search-task', { ...owner, params: { description: marker, includeCompleted: 'yes' } })).status).toBe(400);
        });

        it('finds a task by the text of its decision and returns the decisions with it', async () => {
            const marker = word('verdict');
            const taskId = await createTask('search by decision');
            const plain = (await post(taskId, `<p>plain ${marker}</p>`)).data.response;
            expect(await search(marker, { completed: true })).toEqual([]);

            await decide(plain.id, true);
            const [found] = await search(marker.toUpperCase(), { completed: true });
            expect(found.id).toBe(taskId);
            expect(found.decisions).toEqual([{ commentId: plain.id, text: `plain ${marker}` }]);
            expect(found.decisionsTotal).toBe(1);

            expect((await api.patch('/module/tasks', { id: taskId, complete: true }, owner)).status).toBe(200);
            expect(await search(marker, { completed: false })).toEqual([]);
            expect((await search(marker, { completed: true })).map((task) => task.id)).toEqual([taskId]);

            await decide(plain.id, false);
            expect(await search(marker, { completed: true })).toEqual([]);
        });

        it('searches the text without markup and follows edits and deletion', async () => {
            const marker = word('markup');
            const taskId = await createTask('search markup');
            const comment = (await post(taskId, `<p>one <strong>${marker}</strong></p><p>two &amp; three</p>`)).data.response;
            await decide(comment.id, true);

            const [found] = await search(marker);
            expect(found.decisions[0].text).toBe(`one ${marker} two & three`);
            expect((await search('strong')).some((task) => task.id === taskId)).toBe(false);

            const renamed = word('renamed');
            expect((await api.patch(`/module/comments/${comment.id}`, { body: `<p>${renamed}</p>` }, owner)).status).toBe(200);
            expect(await search(marker)).toEqual([]);
            expect((await search(renamed)).map((task) => task.id)).toEqual([taskId]);

            expect((await api.delete(`/module/comments/${comment.id}`, owner)).status).toBe(200);
            expect(await search(renamed)).toEqual([]);
        });

        it('treats % and _ in the query as plain characters', async () => {
            const marker = word('wild');
            const taskId = await createTask(`${marker} 100% sure`);
            await createTask(`${marker} 100 percent`);
            expect((await search(`${marker} 100%`)).map((task) => task.id)).toEqual([taskId]);
            expect(await search(`${marker}_100`)).toEqual([]);
        });

        it('shows three decisions at most, the matching one first, and the total', async () => {
            const marker = word('many');
            const taskId = await createTask('search many decisions');
            const target = (await post(taskId, `<p>${marker}</p>`)).data.response;
            await decide(target.id, true);
            for (const text of ['a', 'b', 'c']) await decide((await post(taskId, `<p>${text}</p>`)).data.response.id, true);

            const [found] = await search(marker);
            expect(found.decisionsTotal).toBe(4);
            expect(found.decisions).toHaveLength(3);
            expect(found.decisions[0]).toEqual({ commentId: target.id, text: marker });
        });

        it('keeps decisions away from a member and a token without comment_can_view', async () => {
            const marker = word('hidden');
            const taskId = await createTask(`${marker} title`);
            const secret = word('secret');
            await decide((await post(taskId, `<p>${secret}</p>`)).data.response.id, true);

            const blind = await addMember('blind', [COMPONENT_CAN_WATCH_CONTENT]);
            expect(await search(secret, { auth: blind.auth })).toEqual([]);
            const [byTitle] = await search(marker, { auth: blind.auth });
            expect(byTitle).toMatchObject({ id: taskId, decisions: [], decisionsTotal: 0 });

            const reader = await addMember('reader', READER);
            expect((await search(secret, { auth: reader.auth })).map((task) => task.id)).toEqual([taskId]);

            const token = await issueToken([COMPONENT_CAN_WATCH_CONTENT], [goalId]);
            expect(await search(secret, { auth: token })).toEqual([]);
            const [tokenByTitle] = await search(marker, { auth: token });
            expect(tokenByTitle).toMatchObject({ id: taskId, decisions: [], decisionsTotal: 0 });
        });
    });

    describe('task lifecycle', () => {
        it('deletes the comments together with the task', async () => {
            const reader = await addMember('lifecycle', READER);
            const taskId = await createTask('lifecycle delete');
            const fileId = await upload('lifecycle.txt');
            const created = (await post(taskId, `<p>${mention(reader)}</p>`, { fileIds: [fileId] })).data.response;
            await notificationsOf(created.id, 1);

            const removed = await api.delete('/module/tasks', { ...owner, data: { taskId } });
            expect(removed.status).toBe(200);

            expect(await db().select().from(CommentsSchema).where(eq(CommentsSchema.taskId, taskId))).toEqual([]);
            expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, created.id))).toEqual([]);
            expect(await db().select().from(CommentFilesSchema).where(eq(CommentFilesSchema.commentId, created.id))).toEqual([]);
            expect(await db().select().from(CommentTaskStatesSchema).where(eq(CommentTaskStatesSchema.taskId, taskId))).toEqual([]);
            expect(await db().select().from(NotificationsSchema).where(eq(NotificationsSchema.commentId, created.id))).toEqual([]);
            expect((await list(taskId)).status).toBe(404);
        });

        it('moves a task with its comments and their attachments', async () => {
            const taskId = await createTask('lifecycle move');
            const stayingTaskId = await createTask('lifecycle stays');
            const ownFile = await upload('travels.txt');
            const sharedFile = await upload('shared.txt');
            const moved = (await post(taskId, '<p>goes along</p>', { fileIds: [ownFile, sharedFile] })).data.response;
            const staying = (await post(stayingTaskId, '<p>stays</p>', { fileIds: [sharedFile] })).data.response;

            const preview = await api.get(`/module/tasks/${taskId}/move-preview?targetGoalId=${otherGoalId}`, owner);
            expect(preview.status).toBe(200);
            expect(preview.data.response.noteFiles).toEqual({ moved: 1, copied: 1, left: 0 });

            const result = await api.post('/module/tasks/move', { taskId, targetGoalId: otherGoalId }, owner);
            expect(result.status).toBe(200);
            expect(result.data.response).toMatchObject({ mode: 'move', goalId: otherGoalId });

            const [comment] = (await list(taskId)).data.response.items;
            expect(comment.id).toBe(moved.id);
            expect(comment.files).toHaveLength(2);
            expect(comment.files.every((file) => file.goalId === otherGoalId)).toBe(true);
            expect(comment.files.map((file) => file.id)).toContain(ownFile);
            expect(comment.files.map((file) => file.id)).not.toContain(sharedFile);
            for (const file of comment.files) expect((await api.get(`/module/files/file/${file.id}`, owner)).status).toBe(200);

            const [kept] = (await list(stayingTaskId)).data.response.items;
            expect(kept.id).toBe(staying.id);
            expect(kept.files.map((file) => file.id)).toEqual([sharedFile]);
            expect(kept.files[0].goalId).toBe(goalId);
        });

        it('leaves a discussion where it is when the mover may not read it: the task is copied instead', async () => {
            const mover = await addMember('blind-mover', [COMPONENT_CAN_WATCH_CONTENT, GoalPermissions.TASKS_CAN_DELETE]);
            const invited = await api.post('/module/collaboration', { goalId: otherGoalId, email: mover.email }, owner);
            const targetRole = await api.post('/module/collaborationroles', { goalId: otherGoalId, roleName: `blind-target-${RUN}` }, owner);
            for (const permission of [...READER, GoalPermissions.COMPONENT_CAN_ADD_TASKS]) await togglePermission(targetRole.data.response.id, permission);
            await api.patch('/module/collaboration', { userId: invited.data.response.id, goalId: otherGoalId, roles: [targetRole.data.response.id] }, owner);

            const taskId = await createTask('lifecycle hidden discussion');
            const secret = (await post(taskId, '<p>only readers of this project may see this</p>')).data.response;
            expect((await list(taskId, mover.auth)).status).toBe(403);

            const preview = await api.get(`/module/tasks/${taskId}/move-preview?targetGoalId=${otherGoalId}`, mover.auth);
            expect(preview.data.response.mode).toBe('copy');
            const result = await api.post('/module/tasks/move', { taskId, targetGoalId: otherGoalId }, mover.auth);
            expect(result.status).toBe(200);
            expect(result.data.response).toMatchObject({ mode: 'copy', goalId: otherGoalId });

            const copyId: number = result.data.response.taskId;
            expect(copyId).not.toBe(taskId);
            expect((await list(copyId, mover.auth)).data.response.items).toEqual([]);
            expect((await list(taskId)).data.response.items.map((c) => c.id)).toEqual([secret.id]);
            expect((await list(taskId, mover.auth)).status).toBe(403);
        });

        it('detaches the attachments a move cannot take along', async () => {
            const mover = await addMember('mover', [
                ...WRITER,
                GoalPermissions.TASKS_CAN_DELETE,
                GoalPermissions.COMPONENT_CAN_ADD_TASKS,
            ]);
            await api.post('/module/collaboration', { goalId: otherGoalId, email: mover.email }, owner);
            const targetRole = await api.post('/module/collaborationroles', { goalId: otherGoalId, roleName: `mover-target-${RUN}` }, owner);
            for (const permission of [...WRITER, GoalPermissions.COMPONENT_CAN_ADD_TASKS]) await togglePermission(targetRole.data.response.id, permission);
            const targetCollab = await db().select({ id: CollaborationUsersSchema.id }).from(CollaborationUsersSchema).where(eq(CollaborationUsersSchema.email, mover.email));
            await api.patch('/module/collaboration', { userId: targetCollab[0].id, goalId: otherGoalId, roles: [targetRole.data.response.id] }, owner);

            const taskId = await createTask('lifecycle move left');
            const fileId = await upload('left-behind.txt');
            await post(taskId, '<p>text survives</p>', { fileIds: [fileId] });

            const preview = await api.get(`/module/tasks/${taskId}/move-preview?targetGoalId=${otherGoalId}`, mover.auth);
            expect(preview.data.response.noteFiles).toEqual({ moved: 0, copied: 0, left: 1 });
            const result = await api.post('/module/tasks/move', { taskId, targetGoalId: otherGoalId }, mover.auth);
            expect(result.status).toBe(200);
            expect(result.data.response.mode).toBe('move');

            const [comment] = (await list(taskId)).data.response.items;
            expect(comment.body).toBe('<p>text survives</p>');
            expect(comment.files).toEqual([]);
            expect(await db().select().from(CommentFilesSchema).where(and(eq(CommentFilesSchema.commentId, comment.id), eq(CommentFilesSchema.fileId, fileId)))).toEqual([]);
            expect((await api.get<Wrapped<FileDto>>(`/module/files/file/${fileId}`, owner)).data.response.goalId).toBe(goalId);
        });
    });

    describe('new projects', () => {
        it('grants the comment permissions to the default roles', async () => {
            const client = await Database.getInstance().getClient();
            try {
                await client.query('SELECT pg_advisory_lock(1401067)');
                await client.query(await fs.readFile(join(MIGRATION_DIR, 'all-triggers.sql'), 'utf-8'));
            } finally {
                await client.query('SELECT pg_advisory_unlock(1401067)');
                client.release();
            }
            const goal = await api.post('/module/goals', { name: `comments-it-roles-${RUN}` }, owner);
            const newGoalId: number = goal.data.response.id;
            try {
                const result = await Database.getInstance().query<{ role: string; permission: string }>(
                    `SELECT r.name AS role, p.name AS permission
                     FROM collaboration.roles r
                     JOIN collaboration.permissions_to_role pr ON pr.role_id = r.id
                     JOIN tv_auth.permissions p ON p.id = pr.permission_id
                     WHERE r.goal_id = $1 AND p.name LIKE 'comment_%'`,
                    [newGoalId]
                );
                const of = (role: string) => result.rows.filter((row) => row.role === role).map((row) => row.permission).sort();
                expect(of('editor')).toEqual(['comment_can_add', 'comment_can_manage', 'comment_can_view']);
                expect(of('executor')).toEqual(['comment_can_add', 'comment_can_view']);
            } finally {
                await api.delete('/module/goals', { ...owner, data: { goalId: newGoalId } });
            }
        });
    });
});
