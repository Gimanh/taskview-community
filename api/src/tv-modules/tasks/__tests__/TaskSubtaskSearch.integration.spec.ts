import axios from 'axios';
import { hashSync } from 'bcryptjs';
import { inArray } from 'drizzle-orm';
import http from 'http';
import { CollaborationUsersSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import { ALL_TASKS_LIST_ID } from '../../../types/tasks.types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1874;
const OWNER_LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';
const RUN = Date.now();

const api = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
});

type Auth = { headers: { Authorization: string } };
type Found = { id: number; parent: { id: number; description: string } | null };
type Listed = { id: number; matchedSubtaskIds: number[] };

const db = () => Database.getInstance().dbDrizzle;
const { COMPONENT_CAN_WATCH_CONTENT, TASKS_CAN_WATCH_SUBTASKS } = GoalPermissions;

const parentText = `release plan ${RUN}`;
const subtaskText = `checklist ${RUN}`;
const nestedText = `deep note ${RUN}`;

let server: http.Server;
let owner: Auth;
let reader: Auth;
let watcher: Auth;
let goalId = 0;
let parentId = 0;
let subtaskId = 0;
let nestedId = 0;
let permissionIds = new Map<string, number>();
const userIds: number[] = [];
let memberSeq = 0;

async function login(loginName: string): Promise<Auth> {
    const response = await api.post('/module/auth/login', { login: loginName, password: PASSWORD });
    expect(response.status).toBe(200);
    return { headers: { Authorization: `Bearer ${response.data.access}` } };
}

async function addMember(label: string, permissions: string[]): Promise<Auth> {
    const email = `s-${label}-${RUN}-${++memberSeq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({
            login: `s${(RUN % 100000).toString(36)}${memberSeq.toString(36)}`,
            email,
            password: hashSync(PASSWORD, 4),
            block: 0,
            confirmEmailCode: '',
        })
        .returning({ id: UsersSchema.id });
    userIds.push(row.id);

    const invited = await api.post('/module/collaboration', { goalId, email }, owner);
    expect(invited.status).toBe(200);
    const role = await api.post('/module/collaborationroles', { goalId, roleName: `${label}-${memberSeq}` }, owner);
    expect(role.status).toBe(200);
    for (const permission of permissions) {
        const toggled = await api.patch(
            '/module/collaborationroles/role-permission',
            { roleId: role.data.response.id, permissionId: permissionIds.get(permission) },
            owner
        );
        expect(toggled.status).toBe(200);
    }
    const assigned = await api.patch(
        '/module/collaboration',
        { userId: invited.data.response.id, goalId, roles: [role.data.response.id] },
        owner
    );
    expect(assigned.status).toBe(200);
    return login(email);
}

async function createTask(description: string, parent?: number): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description, ...(parent ? { parentId: parent } : {}) }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function searchAll(description: string, auth = owner): Promise<Found[]> {
    const response = await api.get('/module/about/search-task', { ...auth, params: { description } });
    expect(response.status).toBe(200);
    return response.data.response;
}

async function searchList(searchText: string, auth = owner): Promise<Listed[]> {
    const response = await api.get('/module/tasks', {
        ...auth,
        params: { goalId, componentId: ALL_TASKS_LIST_ID, page: 0, showCompleted: 0, firstNew: 1, searchText },
    });
    expect(response.status).toBe(200);
    return response.data.response;
}

describe('Subtask search', () => {
    beforeAll(async () => {
        server = new App(port).listen();
        owner = await login(OWNER_LOGIN);

        const goal = await api.post('/module/goals', { name: `subtask-search-${RUN}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;

        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));

        parentId = await createTask(parentText);
        subtaskId = await createTask(subtaskText, parentId);
        nestedId = await createTask(nestedText, subtaskId);
        reader = await addMember('reader', [COMPONENT_CAN_WATCH_CONTENT]);
        watcher = await addMember('watcher', [COMPONENT_CAN_WATCH_CONTENT, TASKS_CAN_WATCH_SUBTASKS]);
    }, 30000);

    afterAll(async () => {
        if (goalId) await api.delete('/module/goals', { ...owner, data: { goalId } });
        if (userIds.length > 0) {
            const emails = await db().select({ email: UsersSchema.email }).from(UsersSchema).where(inArray(UsersSchema.id, userIds));
            await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails.map((row) => row.email)));
            await db().delete(UsersSchema).where(inArray(UsersSchema.id, userIds));
        }
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe('in all projects', () => {
        it('finds a subtask by its text and names its parent', async () => {
            const [found, ...rest] = await searchAll(subtaskText.toUpperCase());
            expect(rest).toEqual([]);
            expect(found.id).toBe(subtaskId);
            expect(found.parent).toEqual({ id: parentId, description: parentText });

            const [top] = await searchAll(parentText);
            expect(top.id).toBe(parentId);
            expect(top.parent).toBeNull();
        });

        it('finds a nested subtask and names its direct parent', async () => {
            const found = await searchAll(nestedText);
            expect(found.map((task) => [task.id, task.parent])).toEqual([[nestedId, { id: subtaskId, description: subtaskText }]]);
        });

        it('finds a subtask by its id', async () => {
            expect((await searchAll(`#${subtaskId}`)).map((task) => task.id)).toEqual([subtaskId]);
        });

        it('keeps subtasks away from a member without task_can_watch_subtasks', async () => {
            expect(await searchAll(subtaskText, reader)).toEqual([]);
            expect(await searchAll(`#${subtaskId}`, reader)).toEqual([]);
            expect(await searchAll(nestedText, reader)).toEqual([]);
            expect((await searchAll(`#${parentId}`, reader)).map((task) => task.id)).toEqual([parentId]);
        });

        it('finds subtasks for a member with task_can_watch_subtasks', async () => {
            const found = await searchAll(subtaskText, watcher);
            expect(found.map((task) => task.id)).toEqual([subtaskId]);
            expect(found[0].parent).toEqual({ id: parentId, description: parentText });
            expect((await searchAll(`#${subtaskId}`, watcher)).map((task) => task.id)).toEqual([subtaskId]);
        });
    });

    describe('in the project list', () => {
        it('returns the parent of a matching subtask with the ids of the matching subtasks', async () => {
            const bySubtask = await searchList(subtaskText.toUpperCase());
            expect(bySubtask.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[parentId, [subtaskId]]]);

            const byParent = await searchList(parentText);
            expect(byParent.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[parentId, []]]);
        });

        it('returns the top task of a nested match with the subtasks on the way to it', async () => {
            const found = await searchList(nestedText);
            expect(found.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[parentId, [subtaskId, nestedId]]]);
        });

        it('takes % and _ in the search text literally', async () => {
            const topId = await createTask(`pricing ${RUN}`);
            const percentId = await createTask(`discount 5%off ${RUN}`, topId);

            const literal = await searchList(`5%off ${RUN}`);
            expect(literal.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[topId, [percentId]]]);
            expect(await searchList(`5_off ${RUN}`)).toEqual([]);
            expect(await searchList(`pric_ng ${RUN}`)).toEqual([]);
        });

        it('matches only the task itself for a member without task_can_watch_subtasks', async () => {
            expect(await searchList(subtaskText, reader)).toEqual([]);
            expect(await searchList(nestedText, reader)).toEqual([]);
            const byParent = await searchList(parentText, reader);
            expect(byParent.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[parentId, []]]);
        });

        it('returns the parent of a matching subtask for a member with task_can_watch_subtasks', async () => {
            const found = await searchList(subtaskText, watcher);
            expect(found.map((task) => [task.id, task.matchedSubtaskIds])).toEqual([[parentId, [subtaskId]]]);
        });
    });
});
