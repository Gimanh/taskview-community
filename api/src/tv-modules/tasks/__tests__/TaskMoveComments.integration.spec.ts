import axios, { type AxiosInstance } from 'axios';
import { hashSync } from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import http from 'http';
import {
    CollaborationUsersSchema,
    CommentFilesSchema,
    CommentMentionsSchema,
    CommentTaskStatesSchema,
    CommentsSchema,
    FileToTaskSchema,
    FilesSchema,
    NotificationsSchema,
    TasksSchema,
    UsersSchema,
} from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type { CommentDto, CommentPageDto } from '../../comments/types';
import type { FileDto } from '../../files/types';
import type { TaskMovePreviewDto, TaskMoveResultDto } from '../task-move.types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1839;
const OWNER_LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';
const RUN = Date.now();

const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    timeout: 4500,
});
const db = () => Database.getInstance().dbDrizzle;

type Auth = { headers: { Authorization: string } };
type Wrapped<T> = { response: T };
type Member = { id: number; email: string; auth: Auth; collabId: number };
type CreateTaskArgs = { goalId: number; description: string; parentId?: number };
type AddMemberArgs = { label: string; goalId: number; permissions: string[] };
type CommentArgs = { taskId: number; body: string; parentId?: number; fileIds?: string[]; auth?: Auth };
type MoveArgs = { taskId: number; targetGoalId: number; auth?: Auth };

const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, TASKS_CAN_DELETE } = GoalPermissions;
const READER = [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW];
const WRITER = [...READER, COMMENT_CAN_ADD];

let server: http.Server;
let owner: Auth;
let ownerId = 0;
let goalA = 0;
let goalB = 0;
let permissionIds = new Map<string, number>();
const goalIds: number[] = [];
const userIds: number[] = [];
const tokenIds: number[] = [];
let memberSeq = 0;

async function createGoal(name: string): Promise<number> {
    const response = await api.post('/module/goals', { name: `${name}-${RUN}` }, owner);
    expect(response.status).toBe(200);
    goalIds.push(response.data.response.id);
    return response.data.response.id;
}

async function createTask(args: CreateTaskArgs): Promise<number> {
    const response = await api.post('/module/tasks', { goalId: args.goalId, description: args.description, parentId: args.parentId }, owner);
    expect(response.status).toBe(200);
    return response.data.response[0]?.id ?? response.data.response.id;
}

async function addMember(args: AddMemberArgs): Promise<Member> {
    const email = `mc-${args.label}-${RUN}-${++memberSeq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({ login: `m${(RUN % 100000).toString(36)}${memberSeq.toString(36)}`, email, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
        .returning({ id: UsersSchema.id });
    userIds.push(row.id);
    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);

    const invited = await api.post('/module/collaboration', { goalId: args.goalId, email }, owner);
    expect(invited.status).toBe(200);
    const collabId: number = invited.data.response.id;
    const role = await api.post('/module/collaborationroles', { goalId: args.goalId, roleName: `${args.label}-${memberSeq}` }, owner);
    expect(role.status).toBe(200);
    for (const permission of args.permissions) {
        const toggled = await api.patch('/module/collaborationroles/role-permission', { roleId: role.data.response.id, permissionId: permissionIds.get(permission) }, owner);
        expect(toggled.status).toBe(200);
    }
    const assigned = await api.patch('/module/collaboration', { userId: collabId, goalId: args.goalId, roles: [role.data.response.id] }, owner);
    expect(assigned.status).toBe(200);
    return { id: row.id, email, collabId, auth: { headers: { Authorization: `Bearer ${login.data.access}` } } };
}

async function comment(args: CommentArgs): Promise<CommentDto> {
    const response = await api.post<Wrapped<CommentDto>>(
        `/module/comments/task/${args.taskId}`,
        { body: args.body, ...(args.parentId ? { parentId: args.parentId } : {}), ...(args.fileIds ? { fileIds: args.fileIds } : {}) },
        args.auth ?? owner
    );
    expect(response.status).toBe(200);
    return response.data.response;
}

async function thread(taskId: number, auth = owner): Promise<CommentDto[]> {
    const response = await api.get<Wrapped<CommentPageDto>>(`/module/comments/task/${taskId}`, auth);
    expect(response.status).toBe(200);
    return response.data.response.items;
}

async function upload(name: string, goalId: number): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([`content of ${name}`], { type: 'text/plain' }), name);
    const response = await api.post<Wrapped<FileDto>>(`/module/files/goal/${goalId}`, form, owner);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

function preview(args: MoveArgs) {
    return api.get<Wrapped<TaskMovePreviewDto>>(`/module/tasks/${args.taskId}/move-preview?targetGoalId=${args.targetGoalId}`, args.auth ?? owner);
}

function move(args: MoveArgs) {
    return api.post<Wrapped<TaskMoveResultDto>>('/module/tasks/move', { taskId: args.taskId, targetGoalId: args.targetGoalId }, args.auth ?? owner);
}

async function tokenWithout(excluded: string[]): Promise<Auth> {
    const allowedPermissions = Object.values(GoalPermissions).filter((p) => !excluded.includes(p));
    const response = await api.post('/module/api-tokens', { name: `move-comments-${RUN}`, allowedPermissions, allowedGoalIds: [] }, owner);
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return { headers: { Authorization: `Bearer ${response.data.response.token}` } };
}

const mention = (user: { id: number }) => `<span data-type="mention" data-id="${user.id}" data-label="x" class="mention">@x</span>`;

async function notificationsAbout(commentIds: number[], expected: number) {
    const read = () =>
        db()
            .select({ commentId: NotificationsSchema.commentId, userId: NotificationsSchema.userId, type: NotificationsSchema.type, taskId: NotificationsSchema.taskId })
            .from(NotificationsSchema)
            .where(inArray(NotificationsSchema.commentId, commentIds));
    for (let attempt = 0; attempt < 40; attempt++) {
        if ((await read()).length >= expected) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return read();
}

async function fileGoal(fileId: string): Promise<number | undefined> {
    const [row] = await db().select({ goalId: FilesSchema.goalId }).from(FilesSchema).where(eq(FilesSchema.id, fileId));
    return row?.goalId;
}

describe('Comments of a task that is moved, copied or deleted', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        server = new App(port).listen();
        const login = await api.post('/module/auth/login', { login: OWNER_LOGIN, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = { headers: { Authorization: `Bearer ${login.data.access}` } };
        const [ownerRow] = await db().select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.email, OWNER_LOGIN));
        ownerId = ownerRow.id;

        goalA = await createGoal('move-comments-A');
        goalB = await createGoal('move-comments-B');
        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));
    }, 30_000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        for (const goalId of goalIds) await api.delete('/module/goals', { ...owner, data: { goalId } });
        if (userIds.length > 0) {
            const emails = await db().select({ email: UsersSchema.email }).from(UsersSchema).where(inArray(UsersSchema.id, userIds));
            await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails.map((row) => row.email)));
            await db().delete(UsersSchema).where(inArray(UsersSchema.id, userIds));
        }
        if (server) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    }, 30_000);

    it('copies a task without its comments and leaves the comments of the original untouched', async () => {
        const auth = await tokenWithout([TASKS_CAN_DELETE]);
        const reader = await addMember({ label: 'copy-reader', goalId: goalA, permissions: READER });
        const root = await createTask({ goalId: goalA, description: 'copied root' });
        const sub = await createTask({ goalId: goalA, description: 'copied sub', parentId: root });
        const fileId = await upload('copy-attachment.txt', goalA);
        const rootComment = await comment({ taskId: root, body: `<p>on the root ${mention(reader)}</p>`, fileIds: [fileId] });
        const reply = await comment({ taskId: root, body: '<p>a reply</p>', parentId: rootComment.id });
        const subComment = await comment({ taskId: sub, body: '<p>on the subtask</p>' });
        await notificationsAbout([rootComment.id], 1);
        const filesInTarget = (await db().select({ id: FilesSchema.id }).from(FilesSchema).where(eq(FilesSchema.goalId, goalB))).length;

        const shown = await preview({ taskId: root, targetGoalId: goalB, auth });
        expect(shown.data.response).toMatchObject({ allowed: true, mode: 'copy', tasks: 2 });
        const copied = await move({ taskId: root, targetGoalId: goalB, auth });
        expect(copied.status).toBe(200);
        expect(copied.data.response.mode).toBe('copy');
        const copyRootId = copied.data.response.taskId;
        expect(copyRootId).not.toBe(root);

        const copySubs = await db().select({ id: TasksSchema.id }).from(TasksSchema).where(eq(TasksSchema.parentId, copyRootId));
        expect(copySubs).toHaveLength(1);
        const copyIds = [copyRootId, copySubs[0].id];
        expect(await db().select().from(CommentsSchema).where(inArray(CommentsSchema.taskId, copyIds))).toEqual([]);
        expect(await db().select().from(CommentTaskStatesSchema).where(inArray(CommentTaskStatesSchema.taskId, copyIds))).toEqual([]);
        expect(await thread(copyRootId)).toEqual([]);
        expect(await thread(copySubs[0].id)).toEqual([]);
        // The attachment of the comment has nothing to copy for: the copy has no comment to show it
        expect(await db().select().from(FilesSchema).where(eq(FilesSchema.goalId, goalB))).toHaveLength(filesInTarget);

        const [original] = await thread(root);
        expect(original).toMatchObject({ id: rootComment.id, taskId: root, body: rootComment.body });
        expect(original.replies.map((r) => r.id)).toEqual([reply.id]);
        expect(original.files.map((file) => [file.id, file.goalId])).toEqual([[fileId, goalA]]);
        expect((await thread(sub)).map((c) => c.id)).toEqual([subComment.id]);
        expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, rootComment.id))).toHaveLength(1);
        expect(await notificationsAbout([rootComment.id], 1)).toEqual([{ commentId: rootComment.id, userId: reader.id, type: 'mention', taskId: root }]);
    });

    it('moves the comments of the task and of its subtasks, with replies, mentions, follow states and notifications', async () => {
        const reader = await addMember({ label: 'move-reader', goalId: goalA, permissions: READER });
        const root = await createTask({ goalId: goalA, description: 'moved root' });
        const sub = await createTask({ goalId: goalA, description: 'moved sub', parentId: root });
        const first = await comment({ taskId: root, body: `<p>first ${mention(reader)}</p>` });
        const reply = await comment({ taskId: root, body: '<p>reply</p>', parentId: first.id });
        const second = await comment({ taskId: root, body: '<p>second</p>' });
        const deletedRoot = await comment({ taskId: root, body: '<p>will be a placeholder</p>' });
        const underDeleted = await comment({ taskId: root, body: '<p>under the placeholder</p>', parentId: deletedRoot.id });
        expect((await api.delete(`/module/comments/${deletedRoot.id}`, owner)).status).toBe(200);
        const edited = await api.patch(`/module/comments/${second.id}`, { body: '<p>second, edited</p>' }, owner);
        expect(edited.status).toBe(200);
        const subComment = await comment({ taskId: sub, body: '<p>on the subtask</p>' });
        await api.put(`/module/comments/task/${root}/state`, { following: false }, reader.auth);
        await notificationsAbout([first.id], 1);

        const moved = await move({ taskId: root, targetGoalId: goalB });
        expect(moved.status).toBe(200);
        expect(moved.data.response).toEqual({ mode: 'move', taskId: root, goalId: goalB });

        const items = await thread(root);
        expect(items.map((c) => [c.id, c.deleted, c.replies.map((r) => r.id)])).toEqual([
            [first.id, false, [reply.id]],
            [second.id, false, []],
            [deletedRoot.id, true, [underDeleted.id]],
        ]);
        expect(items[1].body).toBe('<p>second, edited</p>');
        expect(items[1].editedAt).not.toBeNull();
        expect(items[0].author).toEqual({ id: ownerId, name: OWNER_LOGIN });
        expect((await thread(sub)).map((c) => c.id)).toEqual([subComment.id]);

        expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, first.id))).toHaveLength(1);
        const states = await db().select().from(CommentTaskStatesSchema).where(eq(CommentTaskStatesSchema.taskId, root));
        expect(states.find((state) => state.userId === reader.id)?.subscribed).toBe(false);
        expect(states.find((state) => state.userId === ownerId)?.subscribed).toBe(true);
        expect(await notificationsAbout([first.id], 1)).toEqual([{ commentId: first.id, userId: reader.id, type: 'mention', taskId: root }]);
    });

    it('decides who may read the comments of a moved task by the project it is in now', async () => {
        const sourceWriter = await addMember({ label: 'source-writer', goalId: goalA, permissions: WRITER });
        const targetReader = await addMember({ label: 'target-reader', goalId: goalB, permissions: READER });
        const taskId = await createTask({ goalId: goalA, description: 'moved access' });
        const own = await comment({ taskId, body: '<p>written in the old project</p>', auth: sourceWriter.auth });

        expect((await api.get(`/module/comments/${own.id}`, targetReader.auth)).status).toBe(404);
        expect((await move({ taskId, targetGoalId: goalB })).status).toBe(200);

        expect((await api.get(`/module/comments/task/${taskId}`, sourceWriter.auth)).status).toBe(404);
        expect((await api.get(`/module/comments/${own.id}`, sourceWriter.auth)).status).toBe(404);
        expect((await api.patch(`/module/comments/${own.id}`, { body: '<p>rewritten from outside</p>' }, sourceWriter.auth)).status).toBe(404);
        expect((await api.delete(`/module/comments/${own.id}`, sourceWriter.auth)).status).toBe(404);
        expect((await api.post(`/module/comments/task/${taskId}`, { body: '<p>x</p>' }, sourceWriter.auth)).status).toBe(404);

        const seen = await thread(taskId, targetReader.auth);
        expect(seen.map((c) => [c.id, c.body])).toEqual([[own.id, '<p>written in the old project</p>']]);
    });

    it('stops notifying a follower who has no access to the project the task was moved to', async () => {
        const sourceWriter = await addMember({ label: 'source-follower', goalId: goalA, permissions: WRITER });
        const taskId = await createTask({ goalId: goalA, description: 'moved followers' });
        await comment({ taskId, body: '<p>follows from now on</p>', auth: sourceWriter.auth });
        expect((await move({ taskId, targetGoalId: goalB })).status).toBe(200);

        const after = await comment({ taskId, body: `<p>in the new project ${mention(sourceWriter)}</p>` });
        expect(after.body).toBe('<p>in the new project @x</p>');
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(await notificationsAbout([after.id], 0)).toEqual([]);
    });

    it('moves a file once when comments of the task and of its subtask both show it', async () => {
        const root = await createTask({ goalId: goalA, description: 'shared inside the tree' });
        const sub = await createTask({ goalId: goalA, description: 'shared inside the tree, sub', parentId: root });
        const fileId = await upload('inside-tree.txt', goalA);
        const onRoot = await comment({ taskId: root, body: '<p>root</p>', fileIds: [fileId] });
        const onSub = await comment({ taskId: sub, body: '', fileIds: [fileId] });

        expect((await preview({ taskId: root, targetGoalId: goalB })).data.response.noteFiles).toEqual({ moved: 1, copied: 0, left: 0 });
        expect((await move({ taskId: root, targetGoalId: goalB })).status).toBe(200);

        expect(await fileGoal(fileId)).toBe(goalB);
        expect((await thread(root)).map((c) => [c.id, c.files.map((file) => file.id)])).toEqual([[onRoot.id, [fileId]]]);
        expect((await thread(sub)).map((c) => [c.id, c.files.map((file) => file.id)])).toEqual([[onSub.id, [fileId]]]);
        expect((await api.get(`/module/files/file/${fileId}`, owner)).status).toBe(200);
    });

    it('copies a comment attachment that a task staying behind has among its own files', async () => {
        const taskId = await createTask({ goalId: goalA, description: 'attachment used elsewhere' });
        const staying = await createTask({ goalId: goalA, description: 'keeps the file' });
        const fileId = await upload('linked-elsewhere.txt', goalA);
        const linked = await api.post(`/module/files/task/${staying}/link`, { fileIds: [fileId] }, owner);
        expect(linked.status).toBe(200);
        const moving = await comment({ taskId, body: '<p>look at this</p>', fileIds: [fileId] });

        expect((await preview({ taskId, targetGoalId: goalB })).data.response.noteFiles).toEqual({ moved: 0, copied: 1, left: 0 });
        expect((await move({ taskId, targetGoalId: goalB })).status).toBe(200);

        expect(await fileGoal(fileId)).toBe(goalA);
        expect(await db().select({ taskId: FileToTaskSchema.taskId }).from(FileToTaskSchema).where(eq(FileToTaskSchema.fileId, fileId))).toEqual([{ taskId: staying }]);
        const [item] = await thread(taskId);
        expect(item.id).toBe(moving.id);
        expect(item.files).toHaveLength(1);
        expect(item.files[0].id).not.toBe(fileId);
        expect(item.files[0]).toMatchObject({ goalId: goalB, originalName: 'linked-elsewhere.txt' });
        expect(await db().select().from(CommentFilesSchema).where(eq(CommentFilesSchema.fileId, fileId))).toEqual([]);
    });

    it('deletes the comments of the subtasks together with the parent task', async () => {
        const reader = await addMember({ label: 'delete-tree', goalId: goalA, permissions: READER });
        const root = await createTask({ goalId: goalA, description: 'deleted root' });
        const sub = await createTask({ goalId: goalA, description: 'deleted sub', parentId: root });
        const fileId = await upload('deleted-tree.txt', goalA);
        const onSub = await comment({ taskId: sub, body: `<p>${mention(reader)}</p>`, fileIds: [fileId] });
        const reply = await comment({ taskId: sub, body: '<p>reply</p>', parentId: onSub.id });
        await notificationsAbout([onSub.id], 1);

        expect((await api.delete('/module/tasks', { ...owner, data: { taskId: root } })).status).toBe(200);

        expect(await db().select().from(TasksSchema).where(eq(TasksSchema.id, sub))).toEqual([]);
        expect(await db().select().from(CommentsSchema).where(inArray(CommentsSchema.id, [onSub.id, reply.id]))).toEqual([]);
        expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, onSub.id))).toEqual([]);
        expect(await db().select().from(CommentFilesSchema).where(eq(CommentFilesSchema.commentId, onSub.id))).toEqual([]);
        expect(await db().select().from(CommentTaskStatesSchema).where(eq(CommentTaskStatesSchema.taskId, sub))).toEqual([]);
        expect(await notificationsAbout([onSub.id, reply.id], 0)).toEqual([]);
        expect((await api.get(`/module/comments/${onSub.id}`, owner)).status).toBe(404);
        // The project file itself is not the comment's to delete
        expect(await fileGoal(fileId)).toBe(goalA);
    });

    it('deletes the comments together with the project', async () => {
        const goalId = await createGoal('move-comments-doomed');
        const reader = await addMember({ label: 'delete-project', goalId, permissions: READER });
        const taskId = await createTask({ goalId, description: 'in a doomed project' });
        const created = await comment({ taskId, body: `<p>${mention(reader)}</p>` });
        await notificationsAbout([created.id], 1);

        expect((await api.delete('/module/goals', { ...owner, data: { goalId } })).status).toBe(200);

        expect(await db().select().from(CommentsSchema).where(eq(CommentsSchema.taskId, taskId))).toEqual([]);
        expect(await db().select().from(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, created.id))).toEqual([]);
        expect(await db().select().from(CommentTaskStatesSchema).where(eq(CommentTaskStatesSchema.taskId, taskId))).toEqual([]);
        expect(await notificationsAbout([created.id], 0)).toEqual([]);
        expect((await api.get(`/module/comments/${created.id}`, owner)).status).toBe(404);
        expect((await api.get(`/module/comments/task/${taskId}`, owner)).status).toBe(404);
    });

    it('copies instead of moving when only a subtask has comments the mover may not read', async () => {
        const blind = await tokenWithout([GoalPermissions.COMMENT_CAN_VIEW]);
        const root = await createTask({ goalId: goalA, description: 'blind root' });
        const sub = await createTask({ goalId: goalA, description: 'blind sub', parentId: root });
        const hidden = await comment({ taskId: sub, body: '<p>not for the mover</p>' });
        const reply = await comment({ taskId: sub, body: '<p>nor this</p>', parentId: hidden.id });

        expect((await api.get(`/module/comments/task/${sub}`, blind)).status).toBe(403);
        expect((await preview({ taskId: root, targetGoalId: goalB, auth: blind })).data.response).toMatchObject({ allowed: true, mode: 'copy', tasks: 2 });
        const result = await move({ taskId: root, targetGoalId: goalB, auth: blind });
        expect(result.status).toBe(200);
        expect(Object.keys(result.data.response).sort()).toEqual(['goalId', 'mode', 'taskId']);
        expect(result.data.response).toMatchObject({ mode: 'copy', goalId: goalB });
        expect(result.data.response.taskId).not.toBe(root);

        const originals = await db().select({ id: TasksSchema.id, goalId: TasksSchema.goalId, parentId: TasksSchema.parentId }).from(TasksSchema).where(inArray(TasksSchema.id, [root, sub]));
        expect(originals.sort((a, b) => a.id - b.id)).toEqual([{ id: root, goalId: goalA, parentId: null }, { id: sub, goalId: goalA, parentId: root }]);
        const [kept] = await thread(sub);
        expect([kept.id, kept.replies.map((r) => r.id)]).toEqual([hidden.id, [reply.id]]);

        const copySubs = await db().select({ id: TasksSchema.id }).from(TasksSchema).where(eq(TasksSchema.parentId, result.data.response.taskId));
        expect(copySubs).toHaveLength(1);
        expect(await db().select().from(CommentsSchema).where(inArray(CommentsSchema.taskId, [result.data.response.taskId, copySubs[0].id]))).toEqual([]);
    });

    it('still moves a task without comments for a mover who may not read comments, whatever other tasks hold', async () => {
        const blind = await tokenWithout([GoalPermissions.COMMENT_CAN_VIEW]);
        const taskId = await createTask({ goalId: goalA, description: 'blind, no comments' });
        const neighbour = await createTask({ goalId: goalA, description: 'neighbour with comments' });
        const elsewhere = await comment({ taskId: neighbour, body: '<p>on another task</p>' });

        expect((await preview({ taskId, targetGoalId: goalB, auth: blind })).data.response).toMatchObject({ allowed: true, mode: 'move', tasks: 1 });
        const result = await move({ taskId, targetGoalId: goalB, auth: blind });
        expect(result.status).toBe(200);
        expect(result.data.response).toEqual({ mode: 'move', taskId, goalId: goalB });
        expect((await thread(neighbour)).map((c) => c.id)).toEqual([elsewhere.id]);
    });

    it('shows a mover who may not read comments the same preview fields as for a task without comments', async () => {
        const blind = await tokenWithout([GoalPermissions.COMMENT_CAN_VIEW]);
        const commented = await createTask({ goalId: goalA, description: 'preview commented' });
        const bare = await createTask({ goalId: goalA, description: 'preview bare' });
        const fileId = await upload('preview-hidden.txt', goalA);
        await comment({ taskId: commented, body: '<p>secret words in a comment</p>', fileIds: [fileId] });

        const withComments = (await preview({ taskId: commented, targetGoalId: goalB, auth: blind })).data.response;
        const without = (await preview({ taskId: bare, targetGoalId: goalB, auth: blind })).data.response;
        expect(Object.keys(withComments).sort()).toEqual(Object.keys(without).sort());
        expect(JSON.stringify(withComments)).not.toContain('secret');
        expect({ ...withComments, mode: null, timeEntries: null, leftBehind: null }).toEqual({ ...without, mode: null, timeEntries: null, leftBehind: null });
    });

    it('moves the discussion once the same mover may read it', async () => {
        const sighted = await tokenWithout([GoalPermissions.COMMENT_CAN_ADD, GoalPermissions.COMMENT_CAN_MANAGE]);
        const taskId = await createTask({ goalId: goalA, description: 'sighted mover' });
        const visible = await comment({ taskId, body: '<p>readable by the mover</p>' });

        const result = await move({ taskId, targetGoalId: goalB, auth: sighted });
        expect(result.data.response).toEqual({ mode: 'move', taskId, goalId: goalB });
        expect((await thread(taskId)).map((c) => c.id)).toEqual([visible.id]);
    });
});
