import axios from 'axios';
import { hashSync } from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type {
    NotificationAccessSpecAuth,
    NotificationAccessSpecMember,
    NotificationAccessSpecNotice,
    NotificationAccessSpecNoticesArgs,
} from './NotificationContentAccess.integration.spec.types';

// cve-23: the notice of an assignment, and the one of a deadline that already passed, carried the task title to a
// member whose role may not read the tasks of the project. Needs the vitest PostgreSQL.

const port = 1883;
const PASSWORD = 'user1!#Q';
const OWNER_LOGIN = 'test@mail.dest';
const RUN = Date.now();
const SECRET = `SECRET-TITLE-${RUN}`;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): NotificationAccessSpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let owner: NotificationAccessSpecAuth;
let goalId = 0;
let permissionIds = new Map<string, number>();
const userIds: number[] = [];
let seq = 0;

async function createUser(label: string) {
    const email = `notice-${label}-${RUN}-${++seq}@ex.test`;
    const [row] = await db()
        .insert(UsersSchema)
        .values({ login: `n${(RUN % 100000).toString(36)}${seq.toString(36)}`, email, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
        .returning({ id: UsersSchema.id });
    userIds.push(row.id);
    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);
    return { id: row.id, email, auth: bearer(login.data.access) };
}

async function addMember(label: string, permissions: string[]): Promise<NotificationAccessSpecMember> {
    const user = await createUser(label);
    const invited = await api.post('/module/collaboration', { goalId, email: user.email }, owner);
    expect(invited.status).toBe(200);
    const role = await api.post('/module/collaborationroles', { goalId, roleName: `${label}-${seq}` }, owner);
    expect(role.status).toBe(200);
    for (const permission of permissions) {
        const toggled = await api.patch('/module/collaborationroles/role-permission', { roleId: role.data.response.id, permissionId: permissionIds.get(permission) }, owner);
        expect(toggled.status).toBe(200);
    }
    const assigned = await api.patch('/module/collaboration', { userId: invited.data.response.id, goalId, roles: [role.data.response.id] }, owner);
    expect(assigned.status).toBe(200);
    return { ...user, collabId: invited.data.response.id };
}

async function overdueTask(): Promise<number> {
    const created = await api.post('/module/tasks', { goalId, description: SECRET, endDate: '2020-01-01' }, owner);
    expect(created.status).toBe(200);
    return created.data.response.id;
}

async function assign(taskId: number, member: NotificationAccessSpecMember) {
    const response = await api.patch('/module/tasks/task-users', { taskId, userIds: [member.collabId] }, owner);
    expect(response.status).toBe(200);
}

async function noticesOf(args: NotificationAccessSpecNoticesArgs): Promise<NotificationAccessSpecNotice[]> {
    let notices: NotificationAccessSpecNotice[] = [];
    await vi.waitFor(
        async () => {
            const response = await api.get('/module/notifications', args.member.auth);
            expect(response.status).toBe(200);
            notices = (response.data.response.notifications as NotificationAccessSpecNotice[]).filter((notice) => notice.taskId === args.taskId);
            for (const type of args.expected) expect(notices.map((notice) => notice.type)).toContain(type);
        },
        { timeout: 10000, interval: 200 }
    );
    return notices;
}

describe('the task text in notifications (cve-23)', () => {
    beforeAll(async () => {
        server = new App(port).listen();
        // the seeded account: a project of a user created here has no organization to invite members into
        const login = await api.post('/module/auth/login', { login: OWNER_LOGIN, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = bearer(login.data.access);
        const goal = await api.post('/module/goals', { name: `notice-access-${RUN}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;
        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));
    }, 30000);

    afterAll(async () => {
        await api.delete('/module/goals', { ...owner, data: { goalId } });
        const emails = await db().select({ email: UsersSchema.email }).from(UsersSchema).where(inArray(UsersSchema.id, userIds));
        await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails.map((row) => row.email)));
        for (const id of userIds) await db().delete(UsersSchema).where(eq(UsersSchema.id, id));
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    it('leaves the title out for an assignee who may see the project but not its tasks', async () => {
        const blind = await addMember('blind', [GoalPermissions.GOAL_CAN_WATCH_CONTENT]);
        const taskId = await overdueTask();
        expect((await api.get(`/module/tasks/${taskId}`, blind.auth)).status).toBe(403);

        await assign(taskId, blind);

        const notices = await noticesOf({ member: blind, taskId, expected: ['assign', 'deadline'] });
        expect(JSON.stringify(notices)).not.toContain(SECRET);
        expect(notices.find((notice) => notice.type === 'assign')).toMatchObject({ title: 'Task: Task', body: expect.stringContaining('Assigned to you by') });
        expect(notices.filter((notice) => notice.type === 'deadline').every((notice) => notice.title === 'Task deadline')).toBe(true);
    });

    it('keeps the title for an assignee who may read the tasks', async () => {
        const reader = await addMember('reader', [GoalPermissions.GOAL_CAN_WATCH_CONTENT, GoalPermissions.COMPONENT_CAN_WATCH_CONTENT]);
        const taskId = await overdueTask();
        expect((await api.get(`/module/tasks/${taskId}`, reader.auth)).status).toBe(200);

        await assign(taskId, reader);

        const notices = await noticesOf({ member: reader, taskId, expected: ['assign', 'deadline'] });
        expect(notices.find((notice) => notice.type === 'assign')?.title).toBe(`Task: ${SECRET}`);
        expect(notices.some((notice) => notice.type === 'deadline' && notice.title === `Task: ${SECRET}`)).toBe(true);
    });

    it('splits one assignment of both: each gets the notice its role allows', async () => {
        const blind = await addMember('blind-both', [GoalPermissions.GOAL_CAN_WATCH_CONTENT]);
        const reader = await addMember('reader-both', [GoalPermissions.GOAL_CAN_WATCH_CONTENT, GoalPermissions.COMPONENT_CAN_WATCH_CONTENT]);
        const taskId = await overdueTask();

        const response = await api.patch('/module/tasks/task-users', { taskId, userIds: [blind.collabId, reader.collabId] }, owner);
        expect(response.status).toBe(200);

        expect(JSON.stringify(await noticesOf({ member: blind, taskId, expected: ['assign', 'deadline'] }))).not.toContain(SECRET);
        expect(JSON.stringify(await noticesOf({ member: reader, taskId, expected: ['assign', 'deadline'] }))).toContain(SECRET);
    });
});
