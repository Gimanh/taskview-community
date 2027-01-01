import axios from 'axios';
import { hashSync } from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, NotificationsSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import type {
    NotificationTokenSpecAssignArgs,
    NotificationTokenSpecAuth,
    NotificationTokenSpecJoinArgs,
    NotificationTokenSpecNotice,
    NotificationTokenSpecTokenArgs,
} from './NotificationTokenScope.integration.spec.types';

// cve-24: the notification routes ignored the projects and permissions an API token is limited to, so a token for
// one project read, and marked as read, the notifications of every other project of its owner. Needs the vitest PostgreSQL.

const port = 1884;
const PASSWORD = 'user1!#Q';
const OWNER_LOGIN = 'test@mail.dest';
const RUN = Date.now();
const TITLE_A = `TITLE-A-${RUN}`;
const TITLE_B = `TITLE-B-${RUN}`;
const READER = [GoalPermissions.GOAL_CAN_WATCH_CONTENT, GoalPermissions.COMPONENT_CAN_WATCH_CONTENT];

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): NotificationTokenSpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let owner: NotificationTokenSpecAuth;
let member: NotificationTokenSpecAuth;
let memberId = 0;
let memberEmail = '';
let goalA = 0;
let goalB = 0;
let taskA = 0;
let taskB = 0;
let permissionIds = new Map<string, number>();

async function createGoal(name: string): Promise<number> {
    const goal = await api.post('/module/goals', { name: `${name}-${RUN}` }, owner);
    expect(goal.status).toBe(200);
    return goal.data.response.id;
}

async function join(args: NotificationTokenSpecJoinArgs): Promise<number> {
    const invited = await api.post('/module/collaboration', { goalId: args.goalId, email: memberEmail }, owner);
    expect(invited.status).toBe(200);
    const role = await api.post('/module/collaborationroles', { goalId: args.goalId, roleName: `reader-${RUN}` }, owner);
    expect(role.status).toBe(200);
    for (const permission of args.permissions) {
        const toggled = await api.patch('/module/collaborationroles/role-permission', { roleId: role.data.response.id, permissionId: permissionIds.get(permission) }, owner);
        expect(toggled.status).toBe(200);
    }
    const assigned = await api.patch('/module/collaboration', { userId: invited.data.response.id, goalId: args.goalId, roles: [role.data.response.id] }, owner);
    expect(assigned.status).toBe(200);
    return invited.data.response.id;
}

async function assignedTask(args: NotificationTokenSpecAssignArgs): Promise<number> {
    const created = await api.post('/module/tasks', { goalId: args.goalId, description: args.title }, owner);
    expect(created.status).toBe(200);
    const taskId = created.data.response.id;
    const response = await api.patch('/module/tasks/task-users', { taskId, userIds: [args.collabId] }, owner);
    expect(response.status).toBe(200);
    return taskId;
}

async function issueToken(args: NotificationTokenSpecTokenArgs): Promise<NotificationTokenSpecAuth> {
    const response = await api.post('/module/api-tokens', { name: `notice-scope-${RUN}`, ...args }, member);
    expect(response.status).toBe(200);
    return bearer(response.data.response.token);
}

async function noticesOf(auth: NotificationTokenSpecAuth): Promise<NotificationTokenSpecNotice[]> {
    const response = await api.get('/module/notifications', auth);
    expect(response.status).toBe(200);
    return (response.data.response.notifications as NotificationTokenSpecNotice[]).filter((notice) => notice.taskId === taskA || notice.taskId === taskB);
}

async function markAllUnread() {
    await db().update(NotificationsSchema).set({ read: false }).where(inArray(NotificationsSchema.taskId, [taskA, taskB]));
}

describe('notifications and the limits of an API token (cve-24)', () => {
    beforeAll(async () => {
        server = new App(port).listen();
        const login = await api.post('/module/auth/login', { login: OWNER_LOGIN, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = bearer(login.data.access);

        memberEmail = `notice-token-${RUN}@ex.test`;
        const [row] = await db()
            .insert(UsersSchema)
            .values({ login: `nt${(RUN % 1000000).toString(36)}`, email: memberEmail, password: hashSync(PASSWORD, 4), block: 0, confirmEmailCode: '' })
            .returning({ id: UsersSchema.id });
        memberId = row.id;
        const memberLogin = await api.post('/module/auth/login', { login: memberEmail, password: PASSWORD });
        expect(memberLogin.status).toBe(200);
        member = bearer(memberLogin.data.access);

        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));

        goalA = await createGoal('notice-token-a');
        goalB = await createGoal('notice-token-b');
        taskA = await assignedTask({ goalId: goalA, collabId: await join({ goalId: goalA, permissions: READER }), title: TITLE_A });
        taskB = await assignedTask({ goalId: goalB, collabId: await join({ goalId: goalB, permissions: READER }), title: TITLE_B });

        await vi.waitFor(
            async () => {
                const titles = (await noticesOf(member)).map((notice) => notice.title);
                expect(titles).toContain(`Task: ${TITLE_A}`);
                expect(titles).toContain(`Task: ${TITLE_B}`);
            },
            { timeout: 10000, interval: 200 }
        );
    }, 30000);

    afterAll(async () => {
        for (const goalId of [goalA, goalB]) await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(CollaborationUsersSchema).where(eq(CollaborationUsersSchema.email, memberEmail));
        await db().delete(UsersSchema).where(eq(UsersSchema.id, memberId));
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    it('gives a token for project A the notifications of A only', async () => {
        const tokenA = await issueToken({ allowedGoalIds: [goalA], allowedPermissions: [] });
        expect((await api.get(`/module/tasks/${taskB}`, tokenA)).status).toBe(403);

        const notices = await noticesOf(tokenA);

        expect(notices.map((notice) => notice.taskId)).toEqual([taskA]);
        expect(JSON.stringify(notices)).not.toContain(TITLE_B);
    });

    it('keeps every notification for the browser session', async () => {
        const taskIds = (await noticesOf(member)).map((notice) => notice.taskId);

        expect(taskIds).toContain(taskA);
        expect(taskIds).toContain(taskB);
    });

    it('lets a token for project A mark as read only what it may see', async () => {
        await markAllUnread();
        const tokenA = await issueToken({ allowedGoalIds: [goalA], allowedPermissions: [] });
        const noticeB = (await noticesOf(member)).find((notice) => notice.taskId === taskB);
        expect(noticeB).toBeDefined();

        expect((await api.patch('/module/notifications/read', { notificationId: noticeB?.id }, tokenA)).status).toBe(200);
        expect((await noticesOf(member)).find((notice) => notice.id === noticeB?.id)?.read).toBe(false);

        expect((await api.patch('/module/notifications/read-all', {}, tokenA)).status).toBe(200);
        const after = await noticesOf(member);
        expect(after.filter((notice) => notice.taskId === taskA).every((notice) => notice.read)).toBe(true);
        expect(after.filter((notice) => notice.taskId === taskB).every((notice) => !notice.read)).toBe(true);
    });

    it('gives no notifications to a token that may not read tasks', async () => {
        const blind = await issueToken({ allowedGoalIds: [], allowedPermissions: [GoalPermissions.GOAL_CAN_WATCH_CONTENT] });

        const notices = await noticesOf(blind);

        expect(notices).toEqual([]);
    });

    it('refuses a token the live channel, push devices and notification settings', async () => {
        const token = await issueToken({ allowedGoalIds: [goalA], allowedPermissions: [] });
        const device = { token: `notice-device-${RUN}`, platform: 'ios', timezone: 'UTC' };

        expect((await api.get('/module/notifications/connection-token', token)).status).toBe(403);
        expect((await api.post('/module/notifications/device/register', device, token)).status).toBe(403);
        expect((await api.post('/module/notifications/device/unregister', { token: device.token }, token)).status).toBe(403);
        expect((await api.put('/module/notifications/preferences', { settings: {} }, token)).status).toBe(403);

        expect((await api.get('/module/notifications/connection-token', member)).status).toBe(200);
        expect((await api.post('/module/notifications/device/register', device, member)).status).toBe(200);
        expect((await api.post('/module/notifications/device/unregister', { token: device.token }, member)).status).toBe(200);
    });
});
