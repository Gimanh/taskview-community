import axios from 'axios';
import { eq, inArray } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, TasksAssigneeSchema, TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import AuthModel from '../../auth/AuthModel';
import type { TaskBulkResult } from '../task-bulk.types';
import type {
    TaskBulkSecuritySpecAuth,
    TaskBulkSecuritySpecOperationCase,
    TaskBulkSecuritySpecRunArgs,
    TaskBulkSecuritySpecState,
    TaskBulkSecuritySpecTaskArgs,
    TaskBulkSecuritySpecTokenArgs,
} from './TaskBulkSecurity.integration.spec.types';

// What POST /module/tasks/bulk must never do: read or change tasks of a project the caller has no access to,
// accept references into another project, return fields the caller may not see, or outlive a revoked access.
// Alice and Bob own separate projects; Carol is a member of Alice's project only. Needs the vitest PostgreSQL.

const port = 1850;
const PASSWORD = 'user1!#Q';
const BOB_SECRET = 'bob-private-marker';
const NOTE_SECRET = 'alice-note-marker';
const MISSING_ID = 2147483600;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): TaskBulkSecuritySpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let alice: TaskBulkSecuritySpecAuth;
let bob: TaskBulkSecuritySpecAuth;
let carol: TaskBulkSecuritySpecAuth;
const emails: string[] = [];
const tokenIds: number[] = [];
const goalIds: number[] = [];
let aliceGoalId = 0;
let aliceSecondGoalId = 0;
let bobGoalId = 0;
let bobListId = 0;
let bobStatusId = 0;
let aliceListId = 0;
let aliceStatusId = 0;
let carolId = 0;
let carolRoleId = 0;
let permissionIds = new Map<string, number>();

async function registerAndLogin(label: string): Promise<TaskBulkSecuritySpecAuth> {
    const email = `${Date.now()}bulk-sec-${label}@mail.dest`;
    emails.push(email);
    const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
    expect(registration.status).toBe(200);

    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error(`registered user ${email} not found`);
    const confirm = await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
    expect(confirm.status).toBe(200);

    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);
    return bearer(login.data.access);
}

async function createGoal(auth: TaskBulkSecuritySpecAuth): Promise<number> {
    const response = await api.post('/module/goals', { name: `bulk-security-${Date.now()}-${goalIds.length}` }, auth);
    expect(response.status).toBe(200);
    goalIds.push(response.data.response.id);
    return response.data.response.id as number;
}

async function createList(auth: TaskBulkSecuritySpecAuth, goalId: number): Promise<number> {
    const response = await api.post('/module/goal_lists', { name: 'bulk security list', goalId }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createStatus(auth: TaskBulkSecuritySpecAuth, goalId: number): Promise<number> {
    const response = await api.post('/module/kanban/add-status', { goalId, name: 'bulk security column' }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createTask(args: TaskBulkSecuritySpecTaskArgs): Promise<number> {
    const { auth, ...task } = args;
    const response = await api.post('/module/tasks', { description: 'bulk security task', ...task }, auth);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

const bobTask = () => createTask({ auth: bob, goalId: bobGoalId, description: BOB_SECRET, note: `<p>${BOB_SECRET}</p>` });
const aliceTask = () => createTask({ auth: alice, goalId: aliceGoalId });

async function bulk(args: TaskBulkSecuritySpecRunArgs) {
    return api.post<{ response: TaskBulkResult }>('/module/tasks/bulk', { taskIds: args.taskIds, operation: args.operation }, args.auth);
}

async function stateOf(taskId: number): Promise<TaskBulkSecuritySpecState> {
    const [row] = await db().select().from(TasksSchema).where(eq(TasksSchema.id, taskId));
    const assignees = await db().select().from(TasksAssigneeSchema).where(eq(TasksAssigneeSchema.taskId, taskId));
    return {
        exists: !!row,
        goalId: row?.goalId ?? null,
        description: row?.description ?? null,
        endDate: row?.endDate ? String(row.endDate).slice(0, 10) : null,
        priorityId: row?.priorityId ?? null,
        complete: row ? !!row.complete : null,
        statusId: row?.statusId ?? null,
        goalListId: row?.goalListId ?? null,
        assignees: assignees.map((assignee) => assignee.collabUserId),
    };
}

async function setCarolPermission(permission: string, enabled: boolean): Promise<void> {
    const response = await api.patch(
        '/module/collaborationroles/role-permission',
        { roleId: carolRoleId, permissionId: permissionIds.get(permission) },
        alice,
    );
    expect(response.status).toBe(200);
    expect(response.data.response.add).toBe(enabled);
}

async function setCarolRoles(roles: number[]): Promise<void> {
    const response = await api.patch('/module/collaboration', { userId: carolId, goalId: aliceGoalId, roles }, alice);
    expect(response.status).toBe(200);
}

async function aliceToken(args: TaskBulkSecuritySpecTokenArgs): Promise<TaskBulkSecuritySpecAuth> {
    const response = await api.post(
        '/module/api-tokens',
        { name: `bulk-security-${Date.now()}-${tokenIds.length}`, allowedPermissions: Object.values(GoalPermissions), allowedGoalIds: [], ...args },
        alice,
    );
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return bearer(response.data.response.token);
}

const OPERATIONS: TaskBulkSecuritySpecOperationCase[] = [
    { name: 'deadline', operation: () => ({ type: 'deadline', endDate: '2027-06-01' }) },
    { name: 'clear deadline', operation: () => ({ type: 'deadline', endDate: null }) },
    { name: 'priority', operation: () => ({ type: 'priority', priorityId: 3 }) },
    { name: 'completion', operation: () => ({ type: 'complete', complete: true }) },
    { name: 'kanban column', operation: () => ({ type: 'status', statusId: aliceStatusId }) },
    { name: 'kanban column of the target project', operation: () => ({ type: 'status', statusId: bobStatusId }) },
    { name: 'list', operation: () => ({ type: 'list', goalListId: aliceListId }) },
    { name: 'list of the target project', operation: () => ({ type: 'list', goalListId: bobListId }) },
    { name: 'assign', operation: () => ({ type: 'assignees', mode: 'add', userIds: [carolId] }) },
    { name: 'unassign', operation: () => ({ type: 'assignees', mode: 'remove', userIds: [carolId] }) },
    { name: 'delete', operation: () => ({ type: 'delete' }) },
];

describe('POST /module/tasks/bulk: access control (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        alice = await registerAndLogin('alice');
        bob = await registerAndLogin('bob');
        carol = await registerAndLogin('carol');

        aliceGoalId = await createGoal(alice);
        aliceSecondGoalId = await createGoal(alice);
        bobGoalId = await createGoal(bob);
        aliceListId = await createList(alice, aliceGoalId);
        aliceStatusId = await createStatus(alice, aliceGoalId);
        bobListId = await createList(bob, bobGoalId);
        bobStatusId = await createStatus(bob, bobGoalId);

        const permissions = await api.get('/module/collaborationroles/all-permissions', alice);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((permission: { id: number; name: string }) => [permission.name, permission.id]));

        const invited = await api.post('/module/collaboration', { goalId: aliceGoalId, email: emails[2] }, alice);
        expect(invited.status).toBe(200);
        carolId = invited.data.response.id;
        const role = await api.post('/module/collaborationroles', { goalId: aliceGoalId, roleName: 'bulk security role' }, alice);
        expect(role.status).toBe(200);
        carolRoleId = role.data.response.id;
        for (const permission of permissionIds.keys()) await setCarolPermission(permission, true);
        await setCarolRoles([carolRoleId]);
    }, 60_000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...alice, data: { id } });
        for (const goalId of goalIds) {
            await api.delete('/module/goals', { ...alice, data: { goalId } });
            await api.delete('/module/goals', { ...bob, data: { goalId } });
        }
        await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails));
        await db().delete(UsersSchema).where(inArray(UsersSchema.email, emails));
        server?.close();
    });

    describe('tasks of a project the caller is not in', () => {
        it.each(OPERATIONS)('$name: is refused, changes nothing and returns nothing about the task', async ({ operation }) => {
            const taskId = await bobTask();
            const before = await stateOf(taskId);

            const response = await bulk({ auth: carol, taskIds: [taskId], operation: operation() });

            expect(response.status).toBe(200);
            expect(response.data.response).toEqual({ updated: [], deleted: [], skipped: [{ taskId, reason: 'forbidden' }] });
            expect(JSON.stringify(response.data)).not.toContain(BOB_SECRET);
            expect(await stateOf(taskId)).toEqual(before);
        });

        it('answers the same for a task that does not exist, so task ids cannot be probed', async () => {
            const foreign = await bobTask();

            const response = await bulk({ auth: carol, taskIds: [foreign, MISSING_ID], operation: { type: 'priority', priorityId: 3 } });

            expect(response.data.response.skipped).toEqual([
                { taskId: foreign, reason: 'forbidden' },
                { taskId: MISSING_ID, reason: 'forbidden' },
            ]);
        });

        it('changes only the own tasks of a mixed request', async () => {
            const own = await aliceTask();
            const foreign = await bobTask();
            const before = await stateOf(foreign);

            const response = await bulk({ auth: carol, taskIds: [foreign, own], operation: { type: 'complete', complete: true } });

            expect(response.data.response.updated.map((task) => task.id)).toEqual([own]);
            expect(response.data.response.skipped).toEqual([{ taskId: foreign, reason: 'forbidden' }]);
            expect(JSON.stringify(response.data)).not.toContain(BOB_SECRET);
            expect(await stateOf(foreign)).toEqual(before);
        });

        it('cannot be redirected to another task through keys injected into the operation', async () => {
            const own = await aliceTask();
            const foreign = await bobTask();
            const before = await stateOf(foreign);

            const response = await bulk({
                auth: carol,
                taskIds: [own],
                operation: { type: 'priority', priorityId: 3, id: foreign, taskId: foreign, goalId: bobGoalId, description: 'injected', taskIds: [foreign] },
            });

            expect(response.status).toBe(200);
            expect(response.data.response.updated.map((task) => task.id)).toEqual([own]);
            expect(await stateOf(foreign)).toEqual(before);
            expect(await stateOf(own)).toMatchObject({ goalId: aliceGoalId, description: 'bulk security task', priorityId: 3 });
        });
    });

    describe('references into another project', () => {
        it('does not move a task into a list or a kanban column of another project, existing or not', async () => {
            const taskId = await aliceTask();
            const before = await stateOf(taskId);
            const invalid = { updated: [], deleted: [], skipped: [{ taskId, reason: 'invalid' }] };

            for (const operation of [
                { type: 'list', goalListId: bobListId },
                { type: 'list', goalListId: MISSING_ID },
                { type: 'status', statusId: bobStatusId },
                { type: 'status', statusId: MISSING_ID },
            ]) {
                const response = await bulk({ auth: alice, taskIds: [taskId], operation });
                expect(response.data.response, JSON.stringify(operation)).toEqual(invalid);
            }
            expect(await stateOf(taskId)).toEqual(before);
        });

        it('does not assign a person who is not a member of the task project', async () => {
            const taskId = await bobTask();

            const response = await bulk({ auth: bob, taskIds: [taskId], operation: { type: 'assignees', mode: 'add', userIds: [carolId] } });

            expect(response.data.response).toEqual({ updated: [], deleted: [], skipped: [{ taskId, reason: 'invalid' }] });
            expect((await stateOf(taskId)).assignees).toEqual([]);
        });
    });

    describe('what comes back', () => {
        it('hides the fields the caller may not see in the returned tasks', async () => {
            const taskId = await createTask({ auth: alice, goalId: aliceGoalId, note: `<p>${NOTE_SECRET}</p>` });
            await bulk({ auth: alice, taskIds: [taskId], operation: { type: 'assignees', mode: 'add', userIds: [carolId] } });

            await setCarolPermission(GoalPermissions.TASK_CAN_WATCH_NOTE, false);
            await setCarolPermission(GoalPermissions.TASKS_CAN_WATCH_ASSIGNED_USERS, false);
            try {
                const response = await bulk({ auth: carol, taskIds: [taskId], operation: { type: 'priority', priorityId: 2 } });

                expect(response.data.response.updated).toHaveLength(1);
                expect(response.data.response.updated[0].note).toBeNull();
                expect(response.data.response.updated[0].assignedUsers).toEqual([]);
                expect(JSON.stringify(response.data)).not.toContain(NOTE_SECRET);
            } finally {
                await setCarolPermission(GoalPermissions.TASK_CAN_WATCH_NOTE, true);
                await setCarolPermission(GoalPermissions.TASKS_CAN_WATCH_ASSIGNED_USERS, true);
            }
        });
    });

    describe('API tokens', () => {
        it('stays inside the projects the token is limited to', async () => {
            const token = await aliceToken({ allowedGoalIds: [aliceGoalId] });
            const inside = await aliceTask();
            const outside = await createTask({ auth: alice, goalId: aliceSecondGoalId });

            const response = await bulk({ auth: token, taskIds: [inside, outside], operation: { type: 'priority', priorityId: 3 } });

            expect(response.status).toBe(200);
            expect(response.data.response.updated.map((task) => task.id)).toEqual([inside]);
            expect(response.data.response.skipped).toEqual([{ taskId: outside, reason: 'forbidden' }]);
            expect((await stateOf(outside)).priorityId).not.toBe(3);
        });

        it('cannot do what the token permissions leave out, even though the owner can', async () => {
            const token = await aliceToken({
                allowedPermissions: Object.values(GoalPermissions).filter((permission) => permission !== GoalPermissions.TASKS_CAN_DELETE),
            });
            const taskId = await aliceTask();

            const removal = await bulk({ auth: token, taskIds: [taskId], operation: { type: 'delete' } });
            const priority = await bulk({ auth: token, taskIds: [taskId], operation: { type: 'priority', priorityId: 3 } });

            expect(removal.data.response).toEqual({ updated: [], deleted: [], skipped: [{ taskId, reason: 'forbidden' }] });
            expect(priority.data.response.skipped).toEqual([]);
            expect(await stateOf(taskId)).toMatchObject({ exists: true, priorityId: 3 });
        });
    });

    describe('requests that must not get through', () => {
        it('rejects callers without a valid session', async () => {
            const taskId = await aliceTask();
            const body = { taskIds: [taskId], operation: { type: 'delete' } };

            expect((await api.post('/module/tasks/bulk', body)).status).toBe(401);
            expect((await api.post('/module/tasks/bulk', body, bearer('not-a-token'))).status).toBe(401);
            expect((await api.post('/module/tasks/bulk', body, bearer('tvk_0000000000000000000000000000000000000000'))).status).toBe(401);
            expect((await stateOf(taskId)).exists).toBe(true);
        });

        it('rejects ids that are not positive integers and oversized people lists', async () => {
            const taskId = await aliceTask();
            const operation = { type: 'delete' };

            for (const taskIds of [[String(taskId)], [-taskId], [0], [1.5], [`${taskId} OR 1=1`], taskId, [[taskId]], null, [taskId, null]]) {
                const response = await bulk({ auth: alice, taskIds, operation });
                expect(response.status, JSON.stringify(taskIds)).toBe(400);
            }
            const crowd = Array.from({ length: 51 }, (_, index) => index + 1);
            expect((await bulk({ auth: alice, taskIds: [taskId], operation: { type: 'assignees', mode: 'add', userIds: crowd } })).status).toBe(400);
            expect((await bulk({ auth: alice, taskIds: [taskId], operation: { type: 'assignees', mode: 'add', userIds: ['1'] } })).status).toBe(400);
            expect((await stateOf(taskId)).exists).toBe(true);
        });
    });

    describe('access that was taken away', () => {
        it('stops working for a member whose role is removed and for one removed from the project', async () => {
            const taskId = await aliceTask();
            const operation = { type: 'priority', priorityId: 3 };
            const forbidden = { updated: [], deleted: [], skipped: [{ taskId, reason: 'forbidden' }] };

            await setCarolRoles([]);
            expect((await bulk({ auth: carol, taskIds: [taskId], operation })).data.response).toEqual(forbidden);

            await setCarolRoles([carolRoleId]);
            expect((await bulk({ auth: carol, taskIds: [taskId], operation })).data.response.skipped).toEqual([]);

            const removed = await api.delete('/module/collaboration', { ...alice, data: { goalId: aliceGoalId, id: carolId } });
            expect(removed.status).toBe(200);
            const again = await aliceTask();
            const afterRemoval = await bulk({ auth: carol, taskIds: [again], operation });
            expect(afterRemoval.data.response).toEqual({ updated: [], deleted: [], skipped: [{ taskId: again, reason: 'forbidden' }] });
            expect((await stateOf(again)).priorityId).not.toBe(3);
        });
    });
});
