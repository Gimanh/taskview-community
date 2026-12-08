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
    TaskBulkPermissionsSpecAuth,
    TaskBulkPermissionsSpecCase,
    TaskBulkPermissionsSpecRunArgs,
    TaskBulkPermissionsSpecState,
    TaskBulkPermissionsSpecToggleArgs,
} from './TaskBulkPermissions.integration.spec.types';

// A project member whose role holds every permission runs each bulk operation; then the one permission that
// operation needs is taken away from the role, the operation must stop working for the member while another
// one still works, and giving the permission back must make it work again. Needs the vitest PostgreSQL.

const port = 1849;
const PASSWORD = 'user1!#Q';
const DEADLINE = '2027-05-20';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (jwt: string): TaskBulkPermissionsSpecAuth => ({ headers: { Authorization: `Bearer ${jwt}` } });

let server: http.Server;
let owner: TaskBulkPermissionsSpecAuth;
let member: TaskBulkPermissionsSpecAuth;
let ownerEmail = '';
let memberEmail = '';
let memberId = 0;
let goalId = 0;
let roleId = 0;
let listId = 0;
let statusId = 0;
let permissionIds = new Map<string, number>();

async function registerAndLogin(email: string): Promise<string> {
    const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
    expect(registration.status).toBe(200);

    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error(`registered user ${email} not found`);
    const confirm = await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
    expect(confirm.status).toBe(200);

    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);
    return login.data.access as string;
}

async function createTask(): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description: 'bulk permission task' }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function setPermission(args: TaskBulkPermissionsSpecToggleArgs): Promise<void> {
    const response = await api.patch(
        '/module/collaborationroles/role-permission',
        { roleId, permissionId: permissionIds.get(args.permission) },
        owner,
    );
    expect(response.status).toBe(200);
    expect(response.data.response.add).toBe(args.enabled);
}

async function roleHas(permission: string): Promise<boolean> {
    const response = await api.get(`/module/collaborationroles/role-to-permissions/${goalId}`, owner);
    expect(response.status).toBe(200);
    const rows = response.data.response as { roleId?: number; role_id?: number; permissionId?: number; permission_id?: number }[];
    return rows.some((row) => (row.roleId ?? row.role_id) === roleId && (row.permissionId ?? row.permission_id) === permissionIds.get(permission));
}

async function bulkAsMember(args: TaskBulkPermissionsSpecRunArgs): Promise<TaskBulkResult> {
    const response = await api.post('/module/tasks/bulk', { taskIds: [args.taskId], operation: args.operation }, member);
    expect(response.status).toBe(200);
    return response.data.response as TaskBulkResult;
}

async function stateOf(taskId: number): Promise<TaskBulkPermissionsSpecState> {
    const [row] = await db().select().from(TasksSchema).where(eq(TasksSchema.id, taskId));
    const assignees = await db().select().from(TasksAssigneeSchema).where(eq(TasksAssigneeSchema.taskId, taskId));
    return {
        exists: !!row,
        endDate: row?.endDate ? String(row.endDate).slice(0, 10) : null,
        priorityId: row?.priorityId ?? null,
        complete: row ? !!row.complete : null,
        statusId: row?.statusId ?? null,
        goalListId: row?.goalListId ?? null,
        assignees: assignees.map((assignee) => assignee.collabUserId),
    };
}

const setPriority = () => ({ type: 'priority', priorityId: 3 }) as const;
const priorityApplied = (state: TaskBulkPermissionsSpecState) => state.priorityId === 3;
const setComplete = () => ({ type: 'complete', complete: true }) as const;
const completeApplied = (state: TaskBulkPermissionsSpecState) => state.complete === true;

const CASES: TaskBulkPermissionsSpecCase[] = [
    {
        name: 'deadline',
        permission: GoalPermissions.TASKS_CAN_EDIT_DEADLINE,
        operation: () => ({ type: 'deadline', endDate: DEADLINE }),
        applied: (state) => state.endDate === DEADLINE,
        control: setPriority,
        controlApplied: priorityApplied,
    },
    {
        name: 'priority',
        permission: GoalPermissions.TASKS_CAN_EDIT_PRIORITY,
        operation: setPriority,
        applied: priorityApplied,
        control: setComplete,
        controlApplied: completeApplied,
    },
    {
        name: 'completion',
        permission: GoalPermissions.TASKS_CAN_EDIT_STATUS,
        operation: setComplete,
        applied: completeApplied,
        control: setPriority,
        controlApplied: priorityApplied,
    },
    {
        name: 'kanban column',
        permission: GoalPermissions.KANBAN_CAN_MANAGE,
        operation: () => ({ type: 'status', statusId }),
        applied: (state) => state.statusId === statusId,
        control: setPriority,
        controlApplied: priorityApplied,
    },
    {
        name: 'list',
        permission: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
        operation: () => ({ type: 'list', goalListId: listId }),
        applied: (state) => state.goalListId === listId,
        control: setPriority,
        controlApplied: priorityApplied,
    },
    {
        name: 'assignees',
        permission: GoalPermissions.TASKS_CAN_ASSIGN_USERS,
        operation: () => ({ type: 'assignees', mode: 'add', userIds: [memberId] }),
        applied: (state) => state.assignees.includes(memberId),
        control: setPriority,
        controlApplied: priorityApplied,
    },
    {
        name: 'delete',
        permission: GoalPermissions.TASKS_CAN_DELETE,
        operation: () => ({ type: 'delete' }),
        applied: (state) => !state.exists,
        control: setPriority,
        controlApplied: priorityApplied,
    },
];

describe('POST /module/tasks/bulk: each operation follows its own permission (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        ownerEmail = `${Date.now()}bulk-perm-owner@mail.dest`;
        memberEmail = `${Date.now()}bulk-perm-member@mail.dest`;
        owner = bearer(await registerAndLogin(ownerEmail));
        member = bearer(await registerAndLogin(memberEmail));

        const goal = await api.post('/module/goals', { name: `bulk-permissions-${Date.now()}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;

        const list = await api.post('/module/goal_lists', { name: 'bulk permissions list', goalId }, owner);
        expect(list.status).toBe(200);
        listId = list.data.response.id;

        const column = await api.post('/module/kanban/add-status', { goalId, name: 'bulk permissions column' }, owner);
        expect(column.status).toBe(200);
        statusId = column.data.response.id;

        const permissions = await api.get('/module/collaborationroles/all-permissions', owner);
        expect(permissions.status).toBe(200);
        permissionIds = new Map(permissions.data.response.map((permission: { id: number; name: string }) => [permission.name, permission.id]));

        const invited = await api.post('/module/collaboration', { goalId, email: memberEmail }, owner);
        expect(invited.status).toBe(200);
        memberId = invited.data.response.id;

        const role = await api.post('/module/collaborationroles', { goalId, roleName: 'bulk permissions role' }, owner);
        expect(role.status).toBe(200);
        roleId = role.data.response.id;
        for (const permission of permissionIds.keys()) await setPermission({ permission, enabled: true });

        const assigned = await api.patch('/module/collaboration', { userId: memberId, goalId, roles: [roleId] }, owner);
        expect(assigned.status).toBe(200);
    }, 60_000);

    afterAll(async () => {
        if (goalId) await api.delete('/module/goals', { ...owner, data: { goalId } });
        const emails = [ownerEmail, memberEmail];
        await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails));
        await db().delete(UsersSchema).where(inArray(UsersSchema.email, emails));
        server?.close();
    });

    it('covers every operation the bulk endpoint accepts', () => {
        const covered = new Set(CASES.map((testCase) => testCase.operation().type));
        expect([...covered].sort()).toEqual(['assignees', 'complete', 'deadline', 'delete', 'list', 'priority', 'status']);
    });

    it('lets a member with every permission run every operation', async () => {
        for (const testCase of CASES) {
            const taskId = await createTask();

            const result = await bulkAsMember({ taskId, operation: testCase.operation() });

            expect(result.skipped, testCase.name).toEqual([]);
            expect(testCase.applied(await stateOf(taskId)), testCase.name).toBe(true);
        }
    });

    it.each(CASES)('$name: stops without $permission and works again once it is back', async (testCase) => {
        const [before, revoked, restored] = [await createTask(), await createTask(), await createTask()];
        const operation = testCase.operation();

        try {
            expect((await bulkAsMember({ taskId: before, operation })).skipped).toEqual([]);
            expect(testCase.applied(await stateOf(before))).toBe(true);

            await setPermission({ permission: testCase.permission, enabled: false });

            const denied = await bulkAsMember({ taskId: revoked, operation });
            expect(denied).toEqual({ updated: [], deleted: [], skipped: [{ taskId: revoked, reason: 'forbidden' }] });
            expect(testCase.applied(await stateOf(revoked))).toBe(false);

            const control = await bulkAsMember({ taskId: revoked, operation: testCase.control() });
            expect(control.skipped).toEqual([]);
            expect(testCase.controlApplied(await stateOf(revoked))).toBe(true);

            await setPermission({ permission: testCase.permission, enabled: true });

            expect((await bulkAsMember({ taskId: restored, operation })).skipped).toEqual([]);
            expect(testCase.applied(await stateOf(restored))).toBe(true);
        } finally {
            if (!(await roleHas(testCase.permission))) await setPermission({ permission: testCase.permission, enabled: true });
        }
    });
});
