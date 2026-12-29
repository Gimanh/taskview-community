import axios, { type AxiosInstance } from 'axios';
import { hashSync } from 'bcryptjs';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import http from 'http';
import { CollaborationUsersSchema, CommentMentionsSchema, CommentsSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type { FileDto } from '../../files/types';
import type { CommentDto, CommentMentionableDto, CommentPageDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1842;
const OWNER_LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';
const RUN = Date.now();
const MISSING_ID = 2147483000;

const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    // A request the server never answers fails its test instead of hanging it
    timeout: 4000,
});

type Auth = { headers: { Authorization: string } };
type Member = { id: number; email: string; auth: Auth; collabId: number; roleId: number };
type Wrapped<T> = { response: T };
type PostExtra = { parentId?: number; fileIds?: string[]; auth?: Auth };
type Answer = { status: number; data: unknown };

const db = () => Database.getInstance().dbDrizzle;
const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE } = GoalPermissions;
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
    const email = `cr-${label}-${RUN}-${++memberSeq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({ login: `r${(RUN % 100000).toString(36)}${memberSeq.toString(36)}`, email, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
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
    for (const permission of permissions) {
        const toggled = await api.patch('/module/collaborationroles/role-permission', { roleId, permissionId: permissionIds.get(permission) }, owner);
        expect(toggled.status).toBe(200);
    }
    const assigned = await api.patch('/module/collaboration', { userId: collabId, goalId: inGoal, roles: [roleId] }, owner);
    expect(assigned.status).toBe(200);
    return { ...user, collabId, roleId };
}

async function createTask(description: string, inGoal = goalId): Promise<number> {
    const response = await api.post('/module/tasks', { goalId: inGoal, description }, owner);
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

async function upload(name: string, inGoal = goalId): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([`content of ${name}`], { type: 'text/plain' }), name);
    const response = await api.post<Wrapped<FileDto>>(`/module/files/goal/${inGoal}`, form, owner);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function issueToken(allowedPermissions: string[]): Promise<Auth> {
    const response = await api.post('/module/api-tokens', { name: `comments-rules-${RUN}`, allowedPermissions, allowedGoalIds: [] }, owner);
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return { headers: { Authorization: `Bearer ${response.data.response.token}` } };
}

async function storedBody(commentId: number): Promise<string> {
    const [row] = await db().select({ body: CommentsSchema.body }).from(CommentsSchema).where(eq(CommentsSchema.id, commentId));
    return row.body;
}

const mention = (user: { id: number }, label = 'someone') =>
    `<span data-type="mention" data-id="${user.id}" data-label="${label}" class="mention">@${label}</span>`;

// Every comment route, asked about one task and one comment
async function everyRoute(taskId: number, commentId: number, auth: Auth): Promise<Answer[]> {
    const responses = await Promise.all([
        api.get(`/module/comments/task/${taskId}`, auth),
        api.post(`/module/comments/task/${taskId}`, { body: '<p>probe</p>' }, auth),
        api.get(`/module/comments/task/${taskId}/state`, auth),
        api.put(`/module/comments/task/${taskId}/state`, { following: true }, auth),
        api.get(`/module/comments/task/${taskId}/mentionable`, auth),
        api.get(`/module/comments/${commentId}`, auth),
        api.patch(`/module/comments/${commentId}`, { body: '<p>probe</p>' }, auth),
        api.delete(`/module/comments/${commentId}`, auth),
    ]);
    return responses.map((response) => ({ status: response.status, data: response.data }));
}

describe('Comments module: rules added after the security review', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        server = new App(port).listen();
        owner = await login(OWNER_LOGIN);
        const [ownerRow] = await db().select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.email, OWNER_LOGIN));
        ownerId = ownerRow.id;

        const goal = await api.post('/module/goals', { name: `comments-rules-${RUN}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;
        const other = await api.post('/module/goals', { name: `comments-rules-other-${RUN}` }, owner);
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

    describe('a task the caller cannot see', () => {
        it('answers a user outside the project exactly as it answers for ids that do not exist', async () => {
            const taskId = await createTask('hidden from outsider');
            const comment = await created(taskId, '<p>hidden</p>');
            const outsider = await createUser('outsider');

            const hidden = await everyRoute(taskId, comment.id, outsider.auth);
            const missing = await everyRoute(MISSING_ID, MISSING_ID, outsider.auth);
            expect(hidden).toEqual(missing);
            expect(hidden.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404, 404, 404]);
            expect(await storedBody(comment.id)).toBe('<p>hidden</p>');
        });

        it('answers a member without component_can_watch_content the same way, whatever comment permissions they hold', async () => {
            const taskId = await createTask('hidden from member');
            const comment = await created(taskId, '<p>hidden</p>');
            const noContent = await addMember('no-content', [COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE]);

            const hidden = await everyRoute(taskId, comment.id, noContent.auth);
            const missing = await everyRoute(MISSING_ID, MISSING_ID, noContent.auth);
            expect(hidden).toEqual(missing);
            expect(await storedBody(comment.id)).toBe('<p>hidden</p>');
        });

        it('keeps 403 for a member who sees the task but holds no comment permission', async () => {
            const taskId = await createTask('visible without comments');
            const comment = await created(taskId, '<p>visible task</p>');
            const plain = await addMember('content-only', [COMPONENT_CAN_WATCH_CONTENT]);

            const answers = await everyRoute(taskId, comment.id, plain.auth);
            expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403, 403, 403, 403, 403]);
        });

        it('does not tell a parent or a file of another project from one that does not exist', async () => {
            const taskId = await createTask('probe by reference');
            const member = await addMember('prober', [...WRITER, GoalPermissions.FILE_CAN_VIEW]);
            const foreignTask = await createTask('probe target', otherGoalId);
            const foreignComment = await created(foreignTask, '<p>other project</p>');
            const foreignFile = await upload('probe-target.txt', otherGoalId);

            const hiddenParent = await post(taskId, '<p>x</p>', { parentId: foreignComment.id, auth: member.auth });
            const missingParent = await post(taskId, '<p>x</p>', { parentId: MISSING_ID, auth: member.auth });
            expect([hiddenParent.status, hiddenParent.data]).toEqual([missingParent.status, missingParent.data]);
            expect(hiddenParent.status).toBe(400);

            const hiddenFile = await post(taskId, '<p>x</p>', { fileIds: [foreignFile], auth: member.auth });
            const missingFile = await post(taskId, '<p>x</p>', { fileIds: ['00000000-0000-4000-8000-000000000000'], auth: member.auth });
            expect([hiddenFile.status, hiddenFile.data]).toEqual([missingFile.status, missingFile.data]);
            expect(hiddenFile.status).toBe(400);
        });
    });

    describe('who may ask for the people to mention', () => {
        it('needs both comment_can_view and comment_can_add, for a member and for an API token', async () => {
            const taskId = await createTask('mentionable access');
            const writer = await addMember('m-writer', WRITER);
            const reader = await addMember('m-reader', READER);
            const adderOnly = await addMember('m-adder', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const moderator = await addMember('m-moderator', [...READER, COMMENT_CAN_MANAGE]);
            const url = `/module/comments/task/${taskId}/mentionable`;

            const allowed = await api.get<Wrapped<CommentMentionableDto[]>>(url, writer.auth);
            expect(allowed.status).toBe(200);
            expect(allowed.data.response.map((person) => person.userId)).toEqual(expect.arrayContaining([ownerId, writer.id, reader.id, moderator.id]));
            expect(allowed.data.response.map((person) => person.userId)).not.toContain(adderOnly.id);

            for (const member of [reader, adderOnly, moderator]) {
                const refused = await api.get(url, member.auth);
                expect(refused.status).toBe(403);
                expect(JSON.stringify(refused.data ?? '')).not.toContain('@');
            }
            expect((await api.get(url, await issueToken([COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]))).status).toBe(403);
            expect((await api.get(url, await issueToken(READER))).status).toBe(403);
            expect((await api.get(url, await issueToken(WRITER))).status).toBe(200);
        });

        it('still lets a member who may write but not read post a comment, without mentions being resolved for others', async () => {
            const taskId = await createTask('adder posts');
            const adderOnly = await addMember('m-adder-posts', [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD]);
            const reader = await addMember('m-adder-target', READER);

            const response = await post(taskId, `<p>ping ${mention(reader)}</p>`, { auth: adderOnly.auth });
            expect(response.status).toBe(200);
            expect(response.data.response.replies).toEqual([]);
            expect(Object.keys(response.data.response).sort()).toEqual(['author', 'body', 'createdAt', 'decidedAt', 'deleted', 'editedAt', 'external', 'files', 'id', 'outbound', 'parentId', 'pinnedAt', 'replies', 'taskId']);
        });
    });

    describe('markup limit', () => {
        const paragraph = '<p><strong>a</strong></p>';

        it('accepts markup up to six times the text limit and refuses more, on create and on edit', async () => {
            const taskId = await createTask('markup boundary');
            expect(paragraph.length * 1200).toBe(30000);

            const atLimit = await post(taskId, paragraph.repeat(1200));
            expect(atLimit.status).toBe(200);
            expect((await storedBody(atLimit.data.response.id)).length).toBe(30000);

            const over = await post(taskId, paragraph.repeat(1201));
            expect(over.status).toBe(400);
            expect(typeof over.data).toBe('string');
            expect(String(over.data).length).toBeGreaterThan(10);

            const small = await created(taskId, '<p>small</p>');
            expect((await api.patch(`/module/comments/${small.id}`, { body: paragraph.repeat(1201) }, owner)).status).toBe(400);
            expect(await storedBody(small.id)).toBe('<p>small</p>');
            expect((await api.patch(`/module/comments/${small.id}`, { body: paragraph.repeat(1200) }, owner)).status).toBe(200);
        });

        it('does not count markup that is thrown away, as long as the request itself is within the limit', async () => {
            const taskId = await createTask('markup discarded');
            const noise = '<div class="x" style="color:red" data-a="1"></div>'.repeat(500);
            expect(noise.length).toBeLessThan(29000);

            const response = await post(taskId, `<p>text</p>${noise}`);
            expect(response.status).toBe(200);
            expect(await storedBody(response.data.response.id)).toBe('<p>text</p>');
        });

        it('accepts a full-length comment in which every sentence is formatted', async () => {
            const taskId = await createTask('markup heavy but real');
            const item = `<li><p><strong>${'word '.repeat(9)}</strong><em>${'word '.repeat(9)}</em><a href="https://taskview.tech/docs">link</a></p></li>`;
            const body = `<ul>${item.repeat(50)}</ul><blockquote><p><code>${'x'.repeat(200)}</code></p></blockquote>`;

            const response = await post(taskId, body);
            expect(response.status).toBe(200);
            expect(response.data.response.body).toContain('<blockquote>');
        });

        it('scales with COMMENTS_MAX_BODY_LENGTH', async () => {
            const taskId = await createTask('markup env');
            process.env.COMMENTS_MAX_BODY_LENGTH = '100';

            expect((await post(taskId, paragraph.repeat(24))).status).toBe(200);
            expect((await post(taskId, paragraph.repeat(25))).status).toBe(400);
        });
    });

    describe('stored body', () => {
        it.each([
            ['an empty paragraph at the end', '<p>text</p><p></p>', '<p>text</p>'],
            ['several empty paragraphs at the end', '<p>text</p><p></p><p>  </p><p><br></p>', '<p>text</p>'],
            ['a line break at the end of the last paragraph', '<p>text<br></p>', '<p>text</p>'],
            ['an empty paragraph after a list', '<ul><li><p>one</p></li></ul><p></p>', '<ul><li><p>one</p></li></ul>'],
            ['an empty paragraph after a quote', '<blockquote><p>q</p></blockquote><p><br></p>', '<blockquote><p>q</p></blockquote>'],
        ])('drops %s', async (_name, sent, stored) => {
            const taskId = await createTask('trailing blanks');
            const comment = await created(taskId, sent);
            expect(comment.body).toBe(stored);
            expect(await storedBody(comment.id)).toBe(stored);

            const other = await created(taskId, '<p>before</p>');
            const edited = await api.patch<Wrapped<CommentDto>>(`/module/comments/${other.id}`, { body: sent }, owner);
            expect(edited.status).toBe(200);
            expect(await storedBody(other.id)).toBe(stored);
        });

        it.each([
            ['an empty paragraph between two paragraphs', '<p>a</p><p></p><p>b</p>'],
            ['a line break inside a paragraph', '<p>a<br />b</p>'],
            ['an empty list item in the middle', '<ul><li><p>a</p></li><li><p></p></li><li><p>b</p></li></ul>'],
            ['text that looks like an empty paragraph', '<p>&lt;p&gt;&lt;/p&gt;</p>'],
        ])('keeps %s', async (_name, sent) => {
            const taskId = await createTask('inner blanks');
            const comment = await created(taskId, sent);
            expect(await storedBody(comment.id)).toBe(sent);
        });

        it('stores an empty body for a comment that is only a file and an empty paragraph', async () => {
            const taskId = await createTask('file and blank');
            const fileId = await upload('only-file.txt');
            const comment = await created(taskId, '<p></p><p><br></p>', { fileIds: [fileId] });
            expect(await storedBody(comment.id)).toBe('');
            expect(comment.files.map((file) => file.id)).toEqual([fileId]);
        });

        it('keeps the stored mentions and the mention rows in step when mentions are nested in each other', async () => {
            const taskId = await createTask('nested mentions');
            const outer = await addMember('nested-outer', READER);
            const inner = await addMember('nested-inner', READER);
            const dirty =
                `<p><span data-type="mention" data-id="${outer.id}" class="mention">@a<span data-type="mention" data-id="${inner.id}" class="mention">@b</span>` +
                `<a href="https://ok.test" onclick="alert(1)">c</a><strong>d</strong></span> tail</p>`;

            const comment = await created(taskId, dirty);
            const body = await storedBody(comment.id);
            expect(body).not.toMatch(/\son\w+\s*=|<script|javascript:/i);
            expect((body.match(/<span\b/g) ?? []).length).toBe((body.match(/<\/span>/g) ?? []).length);
            expect((body.match(/<p>/g) ?? []).length).toBe((body.match(/<\/p>/g) ?? []).length);

            const inBody = [...body.matchAll(/data-type="mention" data-id="(\d+)"/g)].map((match) => Number(match[1])).sort();
            const rows = await db().select({ userId: CommentMentionsSchema.userId }).from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, comment.id));
            expect(rows.map((row) => row.userId).sort()).toEqual([...new Set(inBody)]);
            expect(inBody).toContain(outer.id);
        });

        it.each([
            ['mentions that are never closed', (id: number) => `<p>${`<span data-type="mention" data-id="${id}" class="mention">@x`.repeat(1200)}</p>`],
            ['a long run of empty paragraphs before text', () => `${'<p> </p>'.repeat(9000)}<p>x</p>`],
            ['a long run of line breaks', () => `<p>${'<br>'.repeat(18000)}x</p>`],
            ['a long run of unclosed tags', () => `${'<p><strong><em>'.repeat(5000)}x`],
        ])('answers quickly and without a 5xx for %s', async (_name, build) => {
            const taskId = await createTask('pathological markup');
            const started = Date.now();
            const response = await post(taskId, build(ownerId));
            expect(response.status).toBeLessThan(500);
            expect(Date.now() - started).toBeLessThan(3000);
        });
    });

    describe('replies per comment', () => {
        const seedReplies = async (taskId: number, parentId: number, amount: number) => {
            const rows = await db()
                .insert(CommentsSchema)
                .values(Array.from({ length: amount }, (_, i) => ({ taskId, authorId: ownerId, parentId, body: `<p>${i}</p>` })))
                .returning({ id: CommentsSchema.id });
            return rows.map((row) => row.id);
        };
        const liveReplies = async (parentId: number) =>
            (await db().select({ id: CommentsSchema.id }).from(CommentsSchema).where(and(eq(CommentsSchema.parentId, parentId), isNull(CommentsSchema.deletedAt)))).length;

        it('lets exactly one of several replies sent at once take the last free place', async () => {
            const taskId = await createTask('reply cap race');
            const root = await created(taskId, '<p>root</p>');
            await seedReplies(taskId, root.id, 199);

            const responses = await Promise.all(Array.from({ length: 6 }, (_, i) => post(taskId, `<p>racing ${i}</p>`, { parentId: root.id })));
            const statuses = responses.map((response) => response.status).sort();
            expect(statuses).toEqual([200, 400, 400, 400, 400, 400]);
            expect(await liveReplies(root.id)).toBe(200);
        });

        it('returns all 200 replies with their comment', async () => {
            const taskId = await createTask('reply cap listing');
            const root = await created(taskId, '<p>root</p>');
            await seedReplies(taskId, root.id, 200);

            const page = await api.get<Wrapped<CommentPageDto>>(`/module/comments/task/${taskId}`, owner);
            expect(page.status).toBe(200);
            expect(page.data.response.items[0].replies).toHaveLength(200);
        });

        it('frees a place when a reply is deleted', async () => {
            const taskId = await createTask('reply cap after delete');
            const root = await created(taskId, '<p>root</p>');
            const ids = await seedReplies(taskId, root.id, 200);
            expect((await post(taskId, '<p>full</p>', { parentId: root.id })).status).toBe(400);

            for (const id of ids.slice(0, 3)) expect((await api.delete(`/module/comments/${id}`, owner)).status).toBe(200);
            expect(await liveReplies(root.id)).toBe(197);
            expect((await post(taskId, '<p>fits again</p>', { parentId: root.id })).status).toBe(200);
        });

        it('counts the replies of each comment on its own', async () => {
            const taskId = await createTask('reply cap per root');
            const full = await created(taskId, '<p>full</p>');
            const free = await created(taskId, '<p>free</p>');
            await seedReplies(taskId, full.id, 200);

            expect((await post(taskId, '<p>no</p>', { parentId: full.id })).status).toBe(400);
            expect((await post(taskId, '<p>yes</p>', { parentId: free.id })).status).toBe(200);
        });
    });

    describe('writing at the same moment', () => {
        it('accepts comments of two people who mention each other at once', async () => {
            const taskId = await createTask('mutual mentions');
            const first = await addMember('mutual-a', WRITER);
            const second = await addMember('mutual-b', WRITER);

            const statuses: number[] = [];
            for (let round = 0; round < 8; round++) {
                const pair = await Promise.all([
                    post(taskId, `<p>${mention(second)} from a ${round}</p>`, { auth: first.auth }),
                    post(taskId, `<p>${mention(first)} from b ${round}</p>`, { auth: second.auth }),
                ]);
                statuses.push(...pair.map((response) => response.status));
            }
            expect(statuses).toEqual(Array.from({ length: 16 }, () => 200));
        }, 40000);

        it('accepts replies of three people to one comment at once', async () => {
            const taskId = await createTask('parallel replies');
            const root = await created(taskId, '<p>root</p>');
            const members = [await addMember('par-a', WRITER), await addMember('par-b', WRITER), await addMember('par-c', WRITER)];

            const statuses: number[] = [];
            for (let round = 0; round < 5; round++) {
                const trio = await Promise.all(members.map((member, i) => post(taskId, `<p>reply ${round} ${mention(members[(i + 1) % 3])}</p>`, { parentId: root.id, auth: member.auth })));
                statuses.push(...trio.map((response) => response.status));
            }
            expect(statuses).toEqual(Array.from({ length: 15 }, () => 200));
            const page = await api.get<Wrapped<CommentPageDto>>(`/module/comments/task/${taskId}`, owner);
            expect(page.data.response.items[0].replies).toHaveLength(15);
        }, 40000);

        it('lets exactly as many comments through as the rate limit allows when they arrive together', async () => {
            const taskId = await createTask('rate exact');
            const writer = await addMember('rate-exact', WRITER);
            process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '3';

            const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => post(taskId, `<p>burst ${i}</p>`, { auth: writer.auth })));
            expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 200, 429, 429, 429, 429, 429, 429, 429, 429, 429]);
        });
    });
});
