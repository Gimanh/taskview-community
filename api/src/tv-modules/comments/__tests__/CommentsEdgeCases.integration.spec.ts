import axios, { type AxiosInstance } from 'axios';
import { hashSync } from 'bcryptjs';
import { and, eq, inArray } from 'drizzle-orm';
import http from 'http';
import {
    CollaborationUsersSchema,
    CommentTaskStatesSchema,
    CommentsSchema,
    NotificationsSchema,
    TasksAssigneeSchema,
    UsersSchema,
} from 'taskview-db-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { getCentrifugoClient } from '../../../core/CentrifugoClient';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type { FileDto } from '../../files/types';
import type { CommentDto, CommentMentionableDto, CommentPageDto, CommentTaskStateDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1838;
const OWNER_LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';
const RUN = Date.now();
const MISSING_ID = 2147483000;
const BEYOND_INT4 = 99999999999;

const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    maxBodyLength: Infinity,
    // A request the server never answers fails its test instead of hanging it
    timeout: 4000,
});

type Auth = { headers: { Authorization: string } };
type Member = { id: number; email: string; auth: Auth; collabId: number; roleId: number };
type Wrapped<T> = { response: T };
type PostExtra = { parentId?: number; fileIds?: string[]; auth?: Auth };
type Broadcast = { userIds: number[]; event: string; data: Record<string, unknown> };

const db = () => Database.getInstance().dbDrizzle;
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE, FILE_CAN_VIEW, COMPONENT_CAN_ADD_TASKS } = GoalPermissions;
const READER = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW];
const WRITER = [...READER, COMMENT_CAN_ADD];
const COMMENT_KEYS = ['author', 'body', 'createdAt', 'decidedAt', 'deleted', 'editedAt', 'external', 'files', 'id', 'outbound', 'parentId', 'pinnedAt', 'replies', 'taskId'];
// Markup that must never reach the database, whatever the client sent
const FORBIDDEN = /<(script|img|iframe|style|svg|math|object|embed|form|input|button|link|meta|base)\b|\son\w+\s*=|\sstyle\s*=|javascript:|vbscript:|href="\s*data:|srcdoc/i;

let server: http.Server;
let owner: Auth;
let ownerId = 0;
let goalId = 0;
let otherGoalId = 0;
let permissionIds = new Map<string, number>();
const userIds: number[] = [];
const tokenIds: number[] = [];
const broadcasts: Broadcast[] = [];
let memberSeq = 0;

async function login(loginName: string): Promise<Auth> {
    const response = await api.post('/module/auth/login', { login: loginName, password: PASSWORD });
    expect(response.status).toBe(200);
    return { headers: { Authorization: `Bearer ${response.data.access}` } };
}

async function createUser(label: string): Promise<{ id: number; email: string; auth: Auth }> {
    const email = `ce-${label}-${RUN}-${++memberSeq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({ login: `e${(RUN % 100000).toString(36)}${memberSeq.toString(36)}`, email, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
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

async function createTask(description: string, auth = owner): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function post(taskId: number, body: string, extra: PostExtra = {}) {
    return api.post<Wrapped<CommentDto>>(
        `/module/comments/task/${taskId}`,
        { body, ...(extra.parentId ? { parentId: extra.parentId } : {}), ...(extra.fileIds ? { fileIds: extra.fileIds } : {}) },
        extra.auth ?? owner
    );
}

async function created(taskId: number, body: string, extra: PostExtra = {}): Promise<CommentDto> {
    const response = await post(taskId, body, extra);
    expect(response.status).toBe(200);
    return response.data.response;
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
    const response = await api.post('/module/api-tokens', { name: `comments-edge-${RUN}`, allowedPermissions, allowedGoalIds }, owner);
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return { headers: { Authorization: `Bearer ${response.data.response.token}` } };
}

const mention = (user: { id: number }, label = 'someone') =>
    `<span data-type="mention" data-id="${user.id}" data-label="${label}" class="mention">@${label}</span>`;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function storedBody(commentId: number): Promise<string> {
    const [row] = await db().select({ body: CommentsSchema.body }).from(CommentsSchema).where(eq(CommentsSchema.id, commentId));
    return row.body;
}

function readNotifications(commentId: number) {
    return db()
        .select({ userId: NotificationsSchema.userId, type: NotificationsSchema.type, taskId: NotificationsSchema.taskId })
        .from(NotificationsSchema)
        .where(eq(NotificationsSchema.commentId, commentId));
}

// Notifications are written by event handlers after the response is sent: wait for the expected ones,
// then a little longer so that a notification too many is seen as well
async function notificationsOf(commentId: number, expected: number) {
    for (let attempt = 0; attempt < 40 && expected > 0; attempt++) {
        if ((await readNotifications(commentId)).length >= expected) break;
        await pause(50);
    }
    await pause(350);
    return readNotifications(commentId);
}

async function broadcastsOf(commentId: number, kind: string): Promise<Broadcast[]> {
    const read = () => broadcasts.filter((call) => call.event === 'comments.changed' && call.data.commentId === commentId && call.data.kind === kind);
    for (let attempt = 0; attempt < 40; attempt++) {
        if (read().length > 0) break;
        await pause(50);
    }
    return read();
}

describe('Comments module: edge cases', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        const centrifugo = getCentrifugoClient();
        vi.spyOn(centrifugo, 'isEnabled').mockReturnValue(true);
        vi.spyOn(centrifugo, 'broadcastToUsers').mockImplementation(async (args) => {
            broadcasts.push({ userIds: [...args.userIds], event: args.event, data: { ...args.data } });
            return true;
        });

        server = new App(port).listen();
        owner = await login(OWNER_LOGIN);
        const [ownerRow] = await db().select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.email, OWNER_LOGIN));
        ownerId = ownerRow.id;

        const goal = await api.post('/module/goals', { name: `comments-edge-${RUN}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;
        const other = await api.post('/module/goals', { name: `comments-edge-other-${RUN}` }, owner);
        expect(other.status).toBe(200);
        otherGoalId = other.data.response.id;

        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));
    }, 30000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        for (const id of [goalId, otherGoalId]) if (id) await api.delete('/module/goals', { ...owner, data: { goalId: id } });
        if (userIds.length > 0) {
            const emails = await db().select({ email: UsersSchema.email }).from(UsersSchema).where(inArray(UsersSchema.id, userIds));
            await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails.map((row) => row.email)));
            await db().delete(UsersSchema).where(inArray(UsersSchema.id, userIds));
        }
        if (server) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    }, 30000);

    afterEach(() => {
        delete process.env.COMMENTS_MAX_BODY_LENGTH;
        delete process.env.COMMENTS_MAX_FILES;
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
    });

    describe('input the UI would never send', () => {
        it.each(['abc', '0', '-1', '1.5', String(BEYOND_INT4), '1e3x', '%00'])('answers 4xx for the task id "%s" on every task route', async (id) => {
            const responses = await Promise.all([
                api.get(`/module/comments/task/${id}`, owner),
                api.post(`/module/comments/task/${id}`, { body: '<p>x</p>' }, owner),
                api.get(`/module/comments/task/${id}/state`, owner),
                api.put(`/module/comments/task/${id}/state`, { read: true }, owner),
                api.get(`/module/comments/task/${id}/mentionable`, owner),
            ]);
            for (const response of responses) {
                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.status).toBeLessThan(500);
            }
        });

        it.each(['abc', '0', '-1', '1.5', String(BEYOND_INT4)])('answers 4xx for the comment id "%s" on every comment route', async (id) => {
            const responses = await Promise.all([
                api.get(`/module/comments/${id}`, owner),
                api.patch(`/module/comments/${id}`, { body: '<p>x</p>' }, owner),
                api.delete(`/module/comments/${id}`, owner),
            ]);
            for (const response of responses) {
                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.status).toBeLessThan(500);
            }
        });

        it.each(['limit=abc', 'limit=0', 'limit=-5', 'limit=1.5', 'limit=1000', 'beforeId=abc', 'beforeId=-1', 'beforeId=0', `beforeId=${BEYOND_INT4}`, `limit=${BEYOND_INT4}`, 'limit=1&limit=2'])(
            'never answers 5xx for the list query "%s"',
            async (query) => {
                const taskId = await createTask(`query ${query}`);
                await created(taskId, '<p>one</p>');
                const response = await list(taskId, owner, `?${query}`);
                expect(response.status).toBeLessThan(500);
            }
        );

        it('caps the page size at 50 whatever limit is asked for', async () => {
            const taskId = await createTask('page cap');
            await db().insert(CommentsSchema).values(Array.from({ length: 55 }, (_, i) => ({ taskId, authorId: ownerId, parentId: null, body: `<p>${i}</p>` })));

            const page = await list(taskId, owner, '?limit=1000');
            expect(page.status).toBe(200);
            expect(page.data.response.items).toHaveLength(50);
            expect(page.data.response.nextBeforeId).not.toBeNull();
        });

        it.each([
            ['a number as body', { body: 123 }],
            ['null as body', { body: null }],
            ['an object as body', { body: { html: '<p>x</p>' } }],
            ['an array as body', { body: ['<p>x</p>'] }],
            ['a string as parentId', { body: '<p>x</p>', parentId: '5' }],
            ['zero as parentId', { body: '<p>x</p>', parentId: 0 }],
            ['a negative parentId', { body: '<p>x</p>', parentId: -1 }],
            ['a fractional parentId', { body: '<p>x</p>', parentId: 1.5 }],
            ['a parentId beyond the id range', { body: '<p>x</p>', parentId: BEYOND_INT4 }],
            ['a string as fileIds', { body: '<p>x</p>', fileIds: '00000000-0000-4000-8000-000000000000' }],
            ['numbers as fileIds', { body: '<p>x</p>', fileIds: [1] }],
            ['null among fileIds', { body: '<p>x</p>', fileIds: [null] }],
        ])('refuses %s with a 4xx when creating', async (_name, payload) => {
            const taskId = await createTask('bad payload');
            const response = await api.post(`/module/comments/task/${taskId}`, payload, owner);
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
            expect(await db().select().from(CommentsSchema).where(eq(CommentsSchema.taskId, taskId))).toEqual([]);
        });

        it.each([
            ['no body', {}],
            ['a number as body', { body: 5 }],
            ['a string as fileIds', { body: '<p>x</p>', fileIds: 'nope' }],
            ['an invalid file id', { body: '<p>x</p>', fileIds: ['nope'] }],
        ])('refuses %s with a 4xx when editing and keeps the comment', async (_name, payload) => {
            const taskId = await createTask('bad edit payload');
            const comment = await created(taskId, '<p>intact</p>');
            const response = await api.patch(`/module/comments/${comment.id}`, payload, owner);
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
            expect(await storedBody(comment.id)).toBe('<p>intact</p>');
        });

        it('drops NUL characters, which the database cannot store, instead of failing', async () => {
            const taskId = await createTask('nul characters');
            const posted = await api.post(`/module/comments/task/${taskId}`, { body: '<p>a\u0000b</p>' }, owner);
            expect(posted.status).toBe(200);
            expect(await storedBody(posted.data.response.id)).toBe('<p>ab</p>');

            const edited = await api.patch(`/module/comments/${posted.data.response.id}`, { body: '<p>c\u0000d</p>' }, owner);
            expect(edited.status).toBe(200);
            expect(await storedBody(posted.data.response.id)).toBe('<p>cd</p>');
        });

        it('refuses a body far beyond any limit with a 4xx', async () => {
            const taskId = await createTask('huge body');
            const response = await post(taskId, `<p>${'a'.repeat(300_000)}</p>`);
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
        });

        it.each([
            ['read: false', { read: false }],
            ['read as a string', { read: 'true' }],
            ['following as a string', { following: 'yes' }],
            ['following as a number', { following: 1 }],
        ])('refuses a state update with %s', async (_name, payload) => {
            const taskId = await createTask('bad state');
            expect((await api.put(`/module/comments/task/${taskId}/state`, payload, owner)).status).toBe(400);
        });

        it('ignores fields a client may not set', async () => {
            const taskId = await createTask('mass assignment');
            const otherTaskId = await createTask('mass assignment other');
            const stranger = await createUser('stranger');
            const extras = { id: 1, authorId: stranger.id, author_id: stranger.id, taskId: otherTaskId, createdAt: '2001-01-01T00:00:00.000Z', editedAt: '2001-01-01T00:00:00.000Z', deletedAt: '2001-01-01T00:00:00.000Z' };

            const response = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, { body: '<p>mine</p>', ...extras }, owner);
            expect(response.status).toBe(200);
            const comment = response.data.response;
            expect(comment).toMatchObject({ taskId, author: { id: ownerId, name: OWNER_LOGIN }, editedAt: null, deleted: false });
            expect(new Date(comment.createdAt).getFullYear()).toBeGreaterThan(2020);

            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${comment.id}`, { body: '<p>edited</p>', ...extras, parentId: MISSING_ID }, owner);
            expect(edited.status).toBe(200);
            const [row] = await db().select().from(CommentsSchema).where(eq(CommentsSchema.id, comment.id));
            expect(row).toMatchObject({ taskId, authorId: ownerId, parentId: null, deletedAt: null, body: '<p>edited</p>' });
            expect(row.createdAt.getFullYear()).toBeGreaterThan(2020);
            expect(await db().select().from(CommentsSchema).where(eq(CommentsSchema.taskId, otherTaskId))).toEqual([]);
        });
    });

    describe('response shape', () => {
        it('returns exactly the documented fields for a comment, a reply and a page', async () => {
            const taskId = await createTask('shape');
            const root = await created(taskId, '<p>root</p>');
            await created(taskId, '<p>reply</p>', { parentId: root.id });

            expect(Object.keys(root).sort()).toEqual(COMMENT_KEYS);
            const page = (await list(taskId)).data.response;
            expect(Object.keys(page).sort()).toEqual(['items', 'nextAfterId', 'nextBeforeId']);
            expect(Object.keys(page.items[0]).sort()).toEqual(COMMENT_KEYS);
            expect(Object.keys(page.items[0].replies[0]).sort()).toEqual(COMMENT_KEYS);
            expect(Object.keys(page.items[0].author ?? {}).sort()).toEqual(['id', 'name']);

            const one = (await api.get<Wrapped<CommentDto>>(`/module/comments/${root.id}`, owner)).data.response;
            expect(Object.keys(one).sort()).toEqual(COMMENT_KEYS);
        });

        it('shows a deleted comment with replies as a placeholder that carries nothing of the original', async () => {
            const taskId = await createTask('placeholder shape');
            const author = await addMember('placeholder-author', [...WRITER, FILE_CAN_VIEW]);
            const reader = await addMember('placeholder-mentioned', READER);
            const fileId = await upload('placeholder-shape.txt');
            const root = await created(taskId, `<p>secret ${mention(reader)}</p>`, { fileIds: [fileId], auth: author.auth });
            await api.patch(`/module/comments/${root.id}`, { body: '<p>secret edited</p>' }, author.auth);
            const reply = await created(taskId, '<p>reply</p>', { parentId: root.id });
            expect((await api.delete(`/module/comments/${root.id}`, author.auth)).status).toBe(200);

            const expected = { id: root.id, taskId, parentId: null, author: null, external: null, outbound: null, body: '', createdAt: root.createdAt, editedAt: null, deleted: true, pinnedAt: null, decidedAt: null, files: [] };
            const [listed] = (await list(taskId)).data.response.items;
            expect({ ...listed, replies: [] }).toEqual({ ...expected, replies: [] });
            expect(listed.replies.map((c) => c.id)).toEqual([reply.id]);

            const one = await api.get<Wrapped<CommentDto>>(`/module/comments/${root.id}`, owner);
            expect(one.status).toBe(200);
            expect({ ...one.data.response, replies: [] }).toEqual({ ...expected, replies: [] });
        });

        it('returns exactly the documented fields for the config, the state and the mentionable list', async () => {
            const taskId = await createTask('shape misc');
            await addMember('shape-reader', READER);

            const config = await api.get('/module/comments/config', owner);
            expect(config.data.response).toEqual({ maxBodyLength: 5000, maxFiles: 5 });
            const state = await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, owner);
            expect(Object.keys(state.data.response).sort()).toEqual(['following', 'lastReadCommentId']);
            const people = await api.get<Wrapped<CommentMentionableDto[]>>(`/module/comments/task/${taskId}/mentionable`, owner);
            expect(people.data.response.length).toBeGreaterThanOrEqual(2);
            for (const person of people.data.response) expect(Object.keys(person).sort()).toEqual(['name', 'userId']);
        });
    });

    describe('thread', () => {
        it('pages through live comments and placeholders without repeating or skipping any', async () => {
            const taskId = await createTask('paging placeholders');
            const a = await created(taskId, '<p>a</p>');
            const b = await created(taskId, '<p>b</p>');
            const c = await created(taskId, '<p>c</p>');
            const d = await created(taskId, '<p>d</p>');
            const bReply = await created(taskId, '<p>under b</p>', { parentId: b.id });
            const cReply = await created(taskId, '<p>under c</p>', { parentId: c.id });
            await api.delete(`/module/comments/${cReply.id}`, owner);
            await api.delete(`/module/comments/${b.id}`, owner);
            await api.delete(`/module/comments/${c.id}`, owner);

            const seen: number[] = [];
            let beforeId: number | null = null;
            for (let pageNo = 0; pageNo < 6; pageNo++) {
                const page: CommentPageDto = (await list(taskId, owner, `?limit=1${beforeId ? `&beforeId=${beforeId}` : ''}`)).data.response;
                seen.push(...page.items.map((item) => item.id));
                beforeId = page.nextBeforeId;
                if (beforeId === null) break;
            }
            expect(seen).toEqual([d.id, b.id, a.id]);

            const whole = (await list(taskId)).data.response.items;
            expect(whole.map((item) => [item.id, item.deleted, item.replies.map((r) => r.id)])).toEqual([
                [a.id, false, []],
                [b.id, true, [bReply.id]],
                [d.id, false, []],
            ]);
        });

        it('keeps all replies of a root on its page, however many', async () => {
            const taskId = await createTask('many replies');
            const root = await created(taskId, '<p>root</p>');
            await db().insert(CommentsSchema).values(Array.from({ length: 60 }, (_, i) => ({ taskId, authorId: ownerId, parentId: root.id, body: `<p>r${i}</p>` })));

            const page = (await list(taskId, owner, '?limit=1')).data.response;
            expect(page.items).toHaveLength(1);
            expect(page.items[0].replies).toHaveLength(60);
            const ids = page.items[0].replies.map((reply) => reply.id);
            expect(ids).toEqual([...ids].sort((x, y) => x - y));
        });

        it('hides a deleted reply everywhere and leaves its root in place', async () => {
            const taskId = await createTask('deleted reply');
            const root = await created(taskId, '<p>root</p>');
            const reply = await created(taskId, '<p>reply</p>', { parentId: root.id });

            expect((await api.delete(`/module/comments/${reply.id}`, owner)).status).toBe(200);
            expect((await api.get(`/module/comments/${reply.id}`, owner)).status).toBe(404);
            const [listed] = (await list(taskId)).data.response.items;
            expect(listed).toMatchObject({ id: root.id, deleted: false, body: '<p>root</p>', replies: [] });
            expect((await api.get<Wrapped<CommentDto>>(`/module/comments/${root.id}`, owner)).data.response.replies).toEqual([]);
        });

        it('edits a reply in place: same parent, same position, marked as edited', async () => {
            const taskId = await createTask('edit reply');
            const root = await created(taskId, '<p>root</p>');
            const first = await created(taskId, '<p>first</p>', { parentId: root.id });
            const second = await created(taskId, '<p>second</p>', { parentId: root.id });

            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${first.id}`, { body: '<p><strong>first</strong>, edited</p>' }, owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response).toMatchObject({ id: first.id, parentId: root.id, body: '<p><strong>first</strong>, edited</p>' });
            expect(edited.data.response.editedAt).not.toBeNull();

            const [listed] = (await list(taskId)).data.response.items;
            expect(listed.editedAt).toBeNull();
            expect(listed.replies.map((r) => [r.id, r.editedAt !== null])).toEqual([[first.id, true], [second.id, false]]);
        });

        it('keeps the formatting of a comment: bold, lists, link and code', async () => {
            const taskId = await createTask('formatting');
            const body = '<p><strong>bold</strong> and <em>italic</em> <code>inline</code></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol><pre><code>block</code></pre>';
            const comment = await created(taskId, `${body}<p><a href="https://taskview.tech/docs">docs</a></p>`);

            expect(comment.body).toBe(`${body}<p><a href="https://taskview.tech/docs" target="_blank" rel="noopener noreferrer nofollow">docs</a></p>`);
            expect((await list(taskId)).data.response.items[0].body).toBe(comment.body);
        });

        it('answers 404 for a comment whose task was deleted', async () => {
            const taskId = await createTask('task gone');
            const comment = await created(taskId, '<p>gone with the task</p>');
            expect((await api.delete('/module/tasks', { ...owner, data: { taskId } })).status).toBe(200);

            expect((await api.get(`/module/comments/${comment.id}`, owner)).status).toBe(404);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>x</p>' }, owner)).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, owner)).status).toBe(404);
            expect((await post(taskId, '<p>x</p>')).status).toBe(404);
        });
    });

    describe('access', () => {
        it('does not hand the replies of other people to a member who may write but not read', async () => {
            const taskId = await createTask('adder leak');
            const adderOnly = await addMember('adder-only', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const own = await created(taskId, '<p>blind post</p>', { auth: adderOnly.auth });
            await created(taskId, '<p>confidential answer</p>', { parentId: own.id });

            expect((await list(taskId, adderOnly.auth)).status).toBe(403);
            expect((await api.get(`/module/comments/${own.id}`, adderOnly.auth)).status).toBe(403);

            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${own.id}`, { body: '<p>blind post, edited</p>' }, adderOnly.auth);
            expect(edited.status).toBe(200);
            expect(JSON.stringify(edited.data)).not.toContain('confidential answer');
            expect(edited.data.response.replies).toEqual([]);
        });

        it('refuses the state endpoints to a member who may write but not read', async () => {
            const taskId = await createTask('adder state');
            const adderOnly = await addMember('adder-state', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);

            expect((await api.get(`/module/comments/task/${taskId}/state`, adderOnly.auth)).status).toBe(403);
            expect((await api.put(`/module/comments/task/${taskId}/state`, { read: true }, adderOnly.auth)).status).toBe(403);
            expect((await api.put(`/module/comments/task/${taskId}/state`, { following: true }, adderOnly.auth)).status).toBe(403);
        });

        it('lets a moderator without comment_can_add delete but neither write nor edit', async () => {
            const taskId = await createTask('moderator only');
            const moderator = await addMember('moderator', [...READER, COMMENT_CAN_MANAGE]);
            const comment = await created(taskId, '<p>by owner</p>');

            expect((await post(taskId, '<p>no</p>', { auth: moderator.auth })).status).toBe(403);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>rewritten</p>' }, moderator.auth)).status).toBe(403);
            expect(await storedBody(comment.id)).toBe('<p>by owner</p>');
            expect((await api.delete(`/module/comments/${comment.id}`, moderator.auth)).status).toBe(200);
        });

        it('stops an author who lost comment_can_add from editing and deleting their comment', async () => {
            const taskId = await createTask('lost add');
            const writer = await addMember('lost-add', WRITER);
            const comment = await created(taskId, '<p>while allowed</p>', { auth: writer.auth });

            await togglePermission(writer.roleId, COMMENT_CAN_ADD);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>after</p>' }, writer.auth)).status).toBe(403);
            expect((await api.delete(`/module/comments/${comment.id}`, writer.auth)).status).toBe(403);
            expect(await storedBody(comment.id)).toBe('<p>while allowed</p>');
        });

        it('stops a member removed from the project from reading, editing and deleting their comment', async () => {
            const taskId = await createTask('removed member');
            const writer = await addMember('removed', WRITER);
            const comment = await created(taskId, '<p>before leaving</p>', { auth: writer.auth });

            const removed = await api.delete('/module/collaboration', { ...owner, data: { goalId, id: writer.collabId } });
            expect(removed.status).toBe(200);

            expect((await list(taskId, writer.auth)).status).toBe(404);
            expect((await api.get(`/module/comments/${comment.id}`, writer.auth)).status).toBe(404);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>x</p>' }, writer.auth)).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, writer.auth)).status).toBe(404);
            expect((await api.get(`/module/comments/task/${taskId}/mentionable`, writer.auth)).status).toBe(404);
            expect(await storedBody(comment.id)).toBe('<p>before leaving</p>');
        });

        it('refuses every comment route to an API token restricted to another project', async () => {
            const taskId = await createTask('token other project');
            const comment = await created(taskId, '<p>not for this token</p>');
            const token = await issueToken([...WRITER, COMMENT_CAN_MANAGE], [otherGoalId]);

            expect((await api.get(`/module/comments/${comment.id}`, token)).status).toBe(404);
            expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>x</p>' }, token)).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, token)).status).toBe(404);
            expect((await api.get(`/module/comments/task/${taskId}/state`, token)).status).toBe(404);
            expect((await api.put(`/module/comments/task/${taskId}/state`, { following: true }, token)).status).toBe(404);
            expect((await api.get(`/module/comments/task/${taskId}/mentionable`, token)).status).toBe(404);
            expect(await storedBody(comment.id)).toBe('<p>not for this token</p>');
        });

        it('refuses an API token that has the comment permissions but may not see task content', async () => {
            const taskId = await createTask('token no content');
            const comment = await created(taskId, '<p>content</p>');
            const token = await issueToken([COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE]);

            expect((await list(taskId, token)).status).toBe(404);
            expect((await api.get(`/module/comments/${comment.id}`, token)).status).toBe(404);
            expect((await post(taskId, '<p>x</p>', { auth: token })).status).toBe(404);
            expect((await api.delete(`/module/comments/${comment.id}`, token)).status).toBe(404);
        });

        it('lets a token without comment_can_manage delete only the comments of its owner', async () => {
            const taskId = await createTask('token delete');
            const writer = await addMember('token-victim', WRITER);
            const foreign = await created(taskId, '<p>by a member</p>', { auth: writer.auth });
            const own = await created(taskId, '<p>by the owner</p>');
            const token = await issueToken(WRITER);

            expect((await api.delete(`/module/comments/${foreign.id}`, token)).status).toBe(403);
            expect((await api.delete(`/module/comments/${own.id}`, token)).status).toBe(200);
            expect((await list(taskId)).data.response.items.map((c) => c.id)).toEqual([foreign.id]);
        });

        it('refuses an invalid or revoked credential on every route', async () => {
            const taskId = await createTask('no session');
            const comment = await created(taskId, '<p>x</p>');
            const bad: Auth = { headers: { Authorization: 'Bearer tvk_not-a-real-token' } };

            for (const auth of [bad, undefined]) {
                expect((await api.get(`/module/comments/task/${taskId}`, auth)).status).toBe(401);
                expect((await api.post(`/module/comments/task/${taskId}`, { body: '<p>x</p>' }, auth)).status).toBe(401);
                expect((await api.get(`/module/comments/task/${taskId}/state`, auth)).status).toBe(401);
                expect((await api.put(`/module/comments/task/${taskId}/state`, { read: true }, auth)).status).toBe(401);
                expect((await api.get(`/module/comments/task/${taskId}/mentionable`, auth)).status).toBe(401);
                expect((await api.get(`/module/comments/${comment.id}`, auth)).status).toBe(401);
                expect((await api.patch(`/module/comments/${comment.id}`, { body: '<p>y</p>' }, auth)).status).toBe(401);
                expect((await api.delete(`/module/comments/${comment.id}`, auth)).status).toBe(401);
            }
            expect(await storedBody(comment.id)).toBe('<p>x</p>');
        });

        it('refuses a reply whose parent belongs to a task of another project', async () => {
            const taskId = await createTask('foreign parent');
            const foreignTask = await api.post('/module/tasks', { goalId: otherGoalId, description: 'foreign parent target' }, owner);
            const foreignRoot = await created(foreignTask.data.response.id, '<p>other project</p>');
            const member = await addMember('foreign-parent', WRITER);

            expect((await post(taskId, '<p>x</p>', { parentId: foreignRoot.id, auth: member.auth })).status).toBe(400);
            expect((await post(foreignTask.data.response.id, '<p>x</p>', { auth: member.auth })).status).toBe(404);
            expect((await api.get(`/module/comments/${foreignRoot.id}`, member.auth)).status).toBe(404);
        });
    });

    describe('limits', () => {
        it('counts characters that need escaping once each', async () => {
            const taskId = await createTask('entities length');
            expect((await post(taskId, `<p>${'&lt;'.repeat(5000)}</p>`)).status).toBe(200);
            expect((await post(taskId, `<p>${'&amp;'.repeat(5000)}</p>`)).status).toBe(200);
            expect((await post(taskId, `<p>${'&lt;'.repeat(5001)}</p>`)).status).toBe(400);
        });

        it('applies the length limit to an edit and reports it readably', async () => {
            const taskId = await createTask('edit length');
            const comment = await created(taskId, '<p>short</p>');

            const tooLong = await api.patch(`/module/comments/${comment.id}`, { body: `<p>${'a'.repeat(5001)}</p>` }, owner);
            expect(tooLong.status).toBe(400);
            expect(tooLong.data).toContain('5000');
            expect((await api.patch(`/module/comments/${comment.id}`, { body: `<ul><li><p><em>${'a'.repeat(5000)}</em></p></li></ul>` }, owner)).status).toBe(200);
        });

        it.each([
            ['only a script', '<script>alert(1)</script>'],
            ['only an image', '<p><img src="https://x.test/a.png"></p>'],
            ['only a non-breaking space', '<p>&nbsp;</p>'],
            ['only line breaks', '<p><br></p><p><br></p>'],
            ['only empty formatting', '<p><strong></strong><em> </em></p>'],
        ])('refuses a comment that is empty once cleaned: %s', async (_name, body) => {
            const taskId = await createTask('empty after cleaning');
            expect((await post(taskId, body)).status).toBe(400);
            const comment = await created(taskId, '<p>text</p>');
            expect((await api.patch(`/module/comments/${comment.id}`, { body }, owner)).status).toBe(400);
            expect(await storedBody(comment.id)).toBe('<p>text</p>');
        });

        it('attaches a file listed twice once', async () => {
            const taskId = await createTask('duplicate file');
            const fileId = await upload('duplicate.txt');

            const comment = await created(taskId, '<p>twice</p>', { fileIds: [fileId, fileId, fileId, fileId, fileId, fileId] });
            expect(comment.files.map((file) => file.id)).toEqual([fileId]);
            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${comment.id}`, { body: '<p>twice</p>', fileIds: [fileId, fileId] }, owner);
            expect(edited.status).toBe(200);
            expect(edited.data.response.files.map((file) => file.id)).toEqual([fileId]);
        });

        it('keeps the attachments when an edit does not mention files and drops them when it sends none', async () => {
            const taskId = await createTask('edit files');
            const fileId = await upload('kept.txt');
            const comment = await created(taskId, '<p>with file</p>', { fileIds: [fileId] });

            const textOnly = await api.patch<Wrapped<CommentDto>>(`/module/comments/${comment.id}`, { body: '<p>new text</p>' }, owner);
            expect(textOnly.data.response.files.map((file) => file.id)).toEqual([fileId]);
            const cleared = await api.patch<Wrapped<CommentDto>>(`/module/comments/${comment.id}`, { body: '<p>new text</p>', fileIds: [] }, owner);
            expect(cleared.data.response.files).toEqual([]);
            expect((await api.get(`/module/files/file/${fileId}`, owner)).status).toBe(200);
        });

        it('refuses an edit that attaches a file of another project or needs a right the editor lacks', async () => {
            const taskId = await createTask('edit foreign file');
            const foreign = await upload('foreign-edit.txt', otherGoalId);
            const local = await upload('local-edit.txt');
            const writer = await addMember('edit-no-files', WRITER);
            const byOwner = await created(taskId, '<p>owner</p>');
            const byWriter = await created(taskId, '<p>writer</p>', { auth: writer.auth });

            expect((await api.patch(`/module/comments/${byOwner.id}`, { body: '<p>owner</p>', fileIds: [foreign] }, owner)).status).toBe(400);
            expect((await api.patch(`/module/comments/${byOwner.id}`, { body: '<p>owner</p>', fileIds: ['00000000-0000-4000-8000-000000000000'] }, owner)).status).toBe(400);
            expect((await api.patch(`/module/comments/${byWriter.id}`, { body: '<p>writer</p>', fileIds: [local] }, writer.auth)).status).toBe(403);
            expect((await api.get<Wrapped<CommentDto>>(`/module/comments/${byOwner.id}`, owner)).data.response.files).toEqual([]);
            expect((await api.get<Wrapped<CommentDto>>(`/module/comments/${byWriter.id}`, owner)).data.response.files).toEqual([]);
        });

        it('survives the deletion of an attached project file', async () => {
            const taskId = await createTask('file deleted');
            const fileId = await upload('to-delete.txt');
            const comment = await created(taskId, '<p>see file</p>', { fileIds: [fileId] });

            expect((await api.delete(`/module/files/file/${fileId}`, owner)).status).toBe(200);
            const page = await list(taskId);
            expect(page.status).toBe(200);
            expect(page.data.response.items.map((c) => [c.id, c.body, c.files])).toEqual([[comment.id, '<p>see file</p>', []]]);
        });

        it('holds the rate limit against requests sent at the same moment', async () => {
            const taskId = await createTask('rate limit parallel');
            const writer = await addMember('burst', WRITER);
            process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '3';

            const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => post(taskId, `<p>burst ${i}</p>`, { auth: writer.auth })));
            const statuses = responses.map((response) => response.status);
            expect(statuses.filter((status) => status !== 200 && status !== 429)).toEqual([]);
            const stored = await db().select({ id: CommentsSchema.id }).from(CommentsSchema).where(and(eq(CommentsSchema.taskId, taskId), eq(CommentsSchema.authorId, writer.id)));
            expect(stored.length).toBeLessThanOrEqual(3);
            expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(3);
        });

        it('counts the limit per user across tasks and replies, and leaves edits and other users alone', async () => {
            const firstTask = await createTask('rate limit a');
            const secondTask = await createTask('rate limit b');
            const fast = await addMember('fast', WRITER);
            const calm = await addMember('calm', WRITER);
            process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '2';

            const root = await created(firstTask, '<p>1</p>', { auth: fast.auth });
            expect((await post(firstTask, '<p>2</p>', { parentId: root.id, auth: fast.auth })).status).toBe(200);
            const refused = await post(secondTask, '<p>3</p>', { auth: fast.auth });
            expect(refused.status).toBe(429);
            expect(typeof refused.data).toBe('string');
            expect(String(refused.data).length).toBeGreaterThan(0);

            expect((await api.patch(`/module/comments/${root.id}`, { body: '<p>1, edited</p>' }, fast.auth)).status).toBe(200);
            expect((await post(secondTask, '<p>calm</p>', { auth: calm.auth })).status).toBe(200);
        });
    });

    describe('stored body', () => {
        const vectors: [string, string][] = [
            ['a mixed-case javascript link', '<p><a href="JaVaScRiPt:alert(1)">x</a></p>'],
            ['an entity-encoded javascript link', '<p><a href="&#106;avascript:alert(1)">x</a></p>'],
            ['a javascript link split by a tab', '<p><a href="java&#9;script:alert(1)">x</a></p>'],
            ['a javascript link after a space', '<p><a href=" javascript:alert(1)">x</a></p>'],
            ['a data link', '<p><a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a></p>'],
            ['a vbscript link', '<p><a href="vbscript:msgbox(1)">x</a></p>'],
            ['an svg with a handler', '<svg onload="alert(1)"><circle r="1"></circle></svg><p>x</p>'],
            ['a style attribute', '<p style="background:url(javascript:alert(1))">x</p>'],
            ['a style element', '<style>p{color:red}</style><p>x</p>'],
            ['a tracking image', '<p>x<img src="https://tracker.test/pixel.png"></p>'],
            ['a handler on a link', '<p><a href="https://ok.test" onclick="alert(1)" style="color:red">x</a></p>'],
            ['an iframe with srcdoc', '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe><p>x</p>'],
            ['object and embed', '<p><object data="javascript:alert(1)"></object><embed src="javascript:alert(1)">x</p>'],
            ['a form', '<form action="javascript:alert(1)"><input name="a"><button formaction="javascript:alert(1)">go</button></form><p>x</p>'],
            ['an unclosed script', '<p>x</p><script>alert(1)</script'],
            ['a nested script tag', '<p>x</p><scr<script>ipt>alert(1)</scr</script>ipt>'],
            ['math with xlink', '<p><math><mi xlink:href="javascript:alert(1)">x</mi></math></p>'],
            ['head elements', '<base href="https://evil.test/"><link rel="stylesheet" href="https://evil.test/x.css"><meta http-equiv="refresh" content="0;url=https://evil.test"><p>x</p>'],
            ['a handler on a heading', '<h1 onmouseover="alert(1)">x</h1>'],
        ];

        it.each(vectors)('never stores %s, on create or on edit', async (_name, dirty) => {
            const taskId = await createTask('sanitize vector');
            const comment = await created(taskId, dirty);
            expect(await storedBody(comment.id)).not.toMatch(FORBIDDEN);
            expect(comment.body).not.toMatch(FORBIDDEN);

            const clean = await created(taskId, '<p>clean</p>');
            const edited = await api.patch(`/module/comments/${clean.id}`, { body: dirty }, owner);
            expect(edited.status).toBe(200);
            expect(await storedBody(clean.id)).not.toMatch(FORBIDDEN);
        });

        it('forces every link to open in a new tab without access to the opener', async () => {
            const taskId = await createTask('link attributes');
            const comment = await created(taskId, '<p><a href="https://ok.test/a" target="_self" rel="opener" id="x" class="y" download="f">x</a></p>');
            expect(await storedBody(comment.id)).toBe('<p><a href="https://ok.test/a" target="_blank" rel="noopener noreferrer nofollow">x</a></p>');
        });

        it('strips handlers and styles from a mention and takes its label from the server', async () => {
            const taskId = await createTask('mention attributes');
            const reader = await addMember('mention-attrs', READER);
            const dirty = `<p><span data-type="mention" data-id="${reader.id}" data-label="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;" class="mention evil" style="position:fixed" onmouseover="alert(1)" title="t"><img src=x onerror=alert(1)>@Admin</span></p>`;

            const comment = await created(taskId, dirty);
            expect(await storedBody(comment.id)).toBe(
                `<p><span data-type="mention" data-id="${reader.id}" data-label="${reader.email}" class="mention">@${reader.email}</span></p>`
            );
        });
    });

    describe('mentions', () => {
        it('gives the mentioned user a notification that points at the task and the comment', async () => {
            const taskId = await createTask('mention target');
            const reader = await addMember('mention-target', READER);
            const comment = await created(taskId, `<p>${mention(reader)}</p>`);
            expect(await notificationsOf(comment.id, 1)).toEqual([{ userId: reader.id, type: 'mention', taskId }]);

            const inbox = await api.get('/module/notifications', reader.auth);
            expect(inbox.status).toBe(200);
            const items: { type: string; taskId: number; commentId: number | null }[] = inbox.data.response.items ?? inbox.data.response.notifications ?? inbox.data.response;
            const mine = items.filter((item) => item.commentId === comment.id);
            expect(mine).toHaveLength(1);
            expect(mine[0]).toMatchObject({ type: 'mention', taskId, commentId: comment.id });
        });

        it('notifies once a user mentioned several times in one comment, also in a reply', async () => {
            const taskId = await createTask('mention twice');
            const reader = await addMember('mention-twice', READER);
            const root = await created(taskId, '<p>root</p>');
            const reply = await created(taskId, `<p>${mention(reader)} and ${mention(reader)} and ${mention(reader)}</p>`, { parentId: root.id });

            expect(await notificationsOf(reply.id, 1)).toEqual([{ userId: reader.id, type: 'mention', taskId }]);
        });

        it('notifies once when the same edit that adds a mention arrives several times at once', async () => {
            const taskId = await createTask('mention parallel edit');
            const reader = await addMember('mention-parallel', READER);
            const comment = await created(taskId, '<p>plain</p>');

            const edits = await Promise.all(
                Array.from({ length: 6 }, () => api.patch(`/module/comments/${comment.id}`, { body: `<p>now with ${mention(reader)}</p>` }, owner))
            );
            expect(edits.map((edit) => edit.status)).toEqual([200, 200, 200, 200, 200, 200]);
            expect(await notificationsOf(comment.id, 1)).toEqual([{ userId: reader.id, type: 'mention', taskId }]);
        });

        it('does not notify about an edit that changes only the text', async () => {
            const taskId = await createTask('mention plain edit');
            const reader = await addMember('mention-plain-edit', READER);
            const follower = await addMember('edit-follower', READER);
            await api.put(`/module/comments/task/${taskId}/state`, { following: true }, follower.auth);
            const comment = await created(taskId, `<p>${mention(reader)}</p>`);
            expect((await notificationsOf(comment.id, 2)).map((n) => [n.userId, n.type]).sort()).toEqual([[reader.id, 'mention'], [follower.id, 'comment']].sort());

            expect((await api.patch(`/module/comments/${comment.id}`, { body: `<p>${mention(reader)} with more words</p>` }, owner)).status).toBe(200);
            expect(await notificationsOf(comment.id, 2)).toHaveLength(2);
        });

        it('stores a mention of a member of another project as plain text', async () => {
            const taskId = await createTask('mention other project');
            const elsewhere = await addMember('elsewhere', READER, otherGoalId);

            const comment = await created(taskId, `<p>${mention(elsewhere, 'elsewhere')}</p>`);
            expect(comment.body).toBe('<p>@elsewhere</p>');
            expect(await notificationsOf(comment.id, 0)).toEqual([]);
        });

        it('does not offer people who cannot read the comments, whoever asks', async () => {
            const taskId = await createTask('mentionable set');
            const reader = await addMember('offered', READER);
            const writer = await addMember('asker', WRITER);
            const managerOnly = await addMember('not-offered-manager', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_MANAGE]);
            const noContent = await addMember('not-offered-content', [COMMENT_CAN_VIEW, COMMENT_CAN_ADD]);
            const elsewhere = await addMember('not-offered-elsewhere', READER, otherGoalId);

            const response = await api.get<Wrapped<CommentMentionableDto[]>>(`/module/comments/task/${taskId}/mentionable`, writer.auth);
            expect(response.status).toBe(200);
            const ids = response.data.response.map((person) => person.userId);
            expect(ids).toEqual(expect.arrayContaining([ownerId, reader.id]));
            for (const hidden of [managerOnly, noContent, elsewhere]) expect(ids).not.toContain(hidden.id);
            expect(new Set(ids).size).toBe(ids.length);
        });
    });

    describe('followers', () => {
        it('sends exactly one notification to someone who is creator, assignee, commenter and was mentioned before', async () => {
            const member = await addMember('everything', [...WRITER, COMPONENT_CAN_ADD_TASKS]);
            const taskId = await createTask('one notification', member.auth);
            await db().insert(TasksAssigneeSchema).values({ taskId, collabUserId: member.collabId });
            const root = await created(taskId, '<p>my task</p>', { auth: member.auth });
            await created(taskId, '<p>and a reply</p>', { parentId: root.id, auth: member.auth });
            const earlier = await created(taskId, `<p>${mention(member)}</p>`);
            await notificationsOf(earlier.id, 1);

            const plain = await created(taskId, '<p>news for the member</p>');
            expect(await notificationsOf(plain.id, 1)).toEqual([{ userId: member.id, type: 'comment', taskId }]);

            const reply = await created(taskId, `<p>${mention(member)} again</p>`, { parentId: root.id });
            expect(await notificationsOf(reply.id, 1)).toEqual([{ userId: member.id, type: 'mention', taskId }]);
        });

        it('treats the author of a reply and a previously mentioned user as followers', async () => {
            const taskId = await createTask('followers by activity');
            const replier = await addMember('replier', WRITER);
            const mentioned = await addMember('mentioned-before', READER);
            const root = await created(taskId, `<p>${mention(mentioned)}</p>`);
            await notificationsOf(root.id, 1);
            await created(taskId, '<p>a reply</p>', { parentId: root.id, auth: replier.auth });

            const next = await created(taskId, '<p>next</p>');
            expect((await notificationsOf(next.id, 2)).map((n) => [n.userId, n.type]).sort()).toEqual([[replier.id, 'comment'], [mentioned.id, 'comment']].sort());
        });

        it('notifies again after a user who unfollowed follows the task again', async () => {
            const taskId = await createTask('refollow');
            const member = await addMember('refollow', WRITER);
            await created(taskId, '<p>in</p>', { auth: member.auth });

            await api.put(`/module/comments/task/${taskId}/state`, { following: false }, member.auth);
            const quiet = await created(taskId, '<p>quiet</p>');
            expect(await notificationsOf(quiet.id, 0)).toEqual([]);

            const back = await api.put<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, { following: true }, member.auth);
            expect(back.data.response.following).toBe(true);
            const loud = await created(taskId, '<p>loud</p>');
            expect(await notificationsOf(loud.id, 1)).toEqual([{ userId: member.id, type: 'comment', taskId }]);
        });

        it('lets the creator of a task unfollow it', async () => {
            const member = await addMember('creator-unfollow', [...WRITER, COMPONENT_CAN_ADD_TASKS]);
            const taskId = await createTask('creator unfollows', member.auth);

            const state = await api.put<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, { following: false }, member.auth);
            expect(state.data.response.following).toBe(false);
            const comment = await created(taskId, '<p>for nobody</p>');
            expect(await notificationsOf(comment.id, 0)).toEqual([]);
        });

        it('stops notifying a follower who was removed from the project and drops a mention of them', async () => {
            const taskId = await createTask('follower removed');
            const member = await addMember('follower-removed', WRITER);
            await created(taskId, '<p>follows now</p>', { auth: member.auth });
            expect((await api.delete('/module/collaboration', { ...owner, data: { goalId, id: member.collabId } })).status).toBe(200);

            const comment = await created(taskId, `<p>after ${mention(member, 'gone')}</p>`);
            expect(comment.body).toBe('<p>after @gone</p>');
            expect(await notificationsOf(comment.id, 0)).toEqual([]);
        });

        it('does not make a follower of someone who only opens and reads the thread', async () => {
            const taskId = await createTask('read only visit');
            const reader = await addMember('visitor', READER);
            await created(taskId, '<p>one</p>');

            expect((await list(taskId, reader.auth)).status).toBe(200);
            expect((await api.get(`/module/comments/task/${taskId}/state`, reader.auth)).status).toBe(200);
            await api.put(`/module/comments/task/${taskId}/state`, { read: true }, reader.auth);
            await api.put(`/module/comments/task/${taskId}/state`, { read: true }, reader.auth);

            const states = await db().select().from(CommentTaskStatesSchema).where(and(eq(CommentTaskStatesSchema.taskId, taskId), eq(CommentTaskStatesSchema.userId, reader.id)));
            expect(states.map((state) => state.subscribed)).toEqual([null]);
            const next = await created(taskId, '<p>two</p>');
            expect(await notificationsOf(next.id, 0)).toEqual([]);
            const state = await api.get<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, reader.auth);
            expect(state.data.response.following).toBe(false);
            expect(state.data.response.lastReadCommentId).toBeLessThan(next.id);
        });

        it('keeps a reader who unfollowed unfollowed after they mark the thread as read', async () => {
            const taskId = await createTask('read keeps unfollow');
            const member = await addMember('read-unfollow', [...WRITER, COMPONENT_CAN_ADD_TASKS]);
            await created(taskId, '<p>in</p>', { auth: member.auth });
            await api.put(`/module/comments/task/${taskId}/state`, { following: false }, member.auth);

            const state = await api.put<Wrapped<CommentTaskStateDto>>(`/module/comments/task/${taskId}/state`, { read: true }, member.auth);
            expect(state.data.response.following).toBe(false);
        });

        it('leaves no notification behind when a comment is deleted right after it was posted', async () => {
            const taskId = await createTask('delete race');
            const reader = await addMember('delete-race', READER);
            const ids: number[] = [];
            for (let i = 0; i < 8; i++) {
                const response = await post(taskId, `<p>${mention(reader)} ${i}</p>`);
                expect(response.status).toBe(200);
                ids.push(response.data.response.id);
                expect((await api.delete(`/module/comments/${response.data.response.id}`, owner)).status).toBe(200);
            }
            await pause(800);
            expect(await db().select({ commentId: NotificationsSchema.commentId }).from(NotificationsSchema).where(inArray(NotificationsSchema.commentId, ids))).toEqual([]);
        });
    });

    describe('notification settings', () => {
        const allOff = { push: false, websocket: false, email: false };

        it('sends no comment notification to a user who switched every channel off for comments, mentions still arrive', async () => {
            const taskId = await createTask('settings comments off');
            const member = await addMember('settings-comment', WRITER);
            await created(taskId, '<p>follows</p>', { auth: member.auth });
            const saved = await api.put('/module/notifications/preferences', { settings: { global: { comment: { channels: allOff } } } }, member.auth);
            expect(saved.status).toBe(200);

            const plain = await created(taskId, '<p>plain</p>');
            expect(await notificationsOf(plain.id, 0)).toEqual([]);
            const direct = await created(taskId, `<p>${mention(member)}</p>`);
            expect(await notificationsOf(direct.id, 1)).toEqual([{ userId: member.id, type: 'mention', taskId }]);
        });

        it('sends no mention notification to a user who switched every channel off for mentions, comments still arrive', async () => {
            const taskId = await createTask('settings mentions off');
            const member = await addMember('settings-mention', WRITER);
            await created(taskId, '<p>follows</p>', { auth: member.auth });
            const saved = await api.put('/module/notifications/preferences', { settings: { global: { mention: { channels: allOff } } } }, member.auth);
            expect(saved.status).toBe(200);

            const direct = await created(taskId, `<p>${mention(member)}</p>`);
            expect(await notificationsOf(direct.id, 0)).toEqual([]);
            const plain = await created(taskId, '<p>plain</p>');
            expect(await notificationsOf(plain.id, 1)).toEqual([{ userId: member.id, type: 'comment', taskId }]);
        });
    });

    describe('live updates', () => {
        it('announces a new, an edited and a deleted comment to the people who can read it, with ids only', async () => {
            const taskId = await createTask('live');
            const reader = await addMember('live-reader', READER);
            const blind = await addMember('live-blind', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE]);
            const noContent = await addMember('live-no-content', [COMMENT_CAN_VIEW]);
            const elsewhere = await addMember('live-elsewhere', READER, otherGoalId);
            const root = await created(taskId, '<p>secret words</p>');
            const reply = await created(taskId, '<p>secret reply</p>', { parentId: root.id });

            const [rootCreated] = await broadcastsOf(root.id, 'created');
            expect(rootCreated.data).toEqual({ goalId, taskId, commentId: root.id, parentId: null, kind: 'created' });
            expect(rootCreated.userIds).toEqual(expect.arrayContaining([ownerId, reader.id]));
            for (const hidden of [blind, noContent, elsewhere]) expect(rootCreated.userIds).not.toContain(hidden.id);

            const [replyCreated] = await broadcastsOf(reply.id, 'created');
            expect(replyCreated.data).toEqual({ goalId, taskId, commentId: reply.id, parentId: root.id, kind: 'created' });

            await api.patch(`/module/comments/${reply.id}`, { body: '<p>secret reply, edited</p>' }, owner);
            const [updated] = await broadcastsOf(reply.id, 'updated');
            expect(updated.data).toEqual({ goalId, taskId, commentId: reply.id, parentId: root.id, kind: 'updated' });
            expect(updated.userIds).toContain(reader.id);

            await api.delete(`/module/comments/${reply.id}`, owner);
            const [deleted] = await broadcastsOf(reply.id, 'deleted');
            expect(deleted.data).toEqual({ goalId, taskId, commentId: reply.id, parentId: root.id, kind: 'deleted' });
            expect(deleted.userIds).toContain(reader.id);
            for (const hidden of [blind, noContent, elsewhere]) expect(deleted.userIds).not.toContain(hidden.id);

            const sent = JSON.stringify(broadcasts.filter((call) => call.event === 'comments.changed' && call.data.taskId === taskId));
            expect(sent).not.toContain('secret');
        });

        it('announces nothing for a request that was refused', async () => {
            const taskId = await createTask('live refused');
            const reader = await addMember('live-refused', READER);
            const comment = await created(taskId, '<p>stays</p>');
            await broadcastsOf(comment.id, 'created');

            await api.patch(`/module/comments/${comment.id}`, { body: '<p>x</p>' }, reader.auth);
            await api.delete(`/module/comments/${comment.id}`, reader.auth);
            await post(taskId, '', { auth: owner });
            await pause(300);
            const calls = broadcasts.filter((call) => call.event === 'comments.changed' && call.data.taskId === taskId);
            expect(calls.map((call) => call.data.kind)).toEqual(['created']);
        });
    });
});
