import axios from 'axios';
import { eq } from 'drizzle-orm';
import type http from 'http';
import { TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions, type GoalPermissionType } from '../../../types/auth.types';
import AuthModel from '../../auth/AuthModel';
import type { TaskKanbanColumnSpecAuth, TaskKanbanColumnSpecMoveArgs } from './TaskKanbanColumnPermission.integration.spec.types';

// Issue #162: moving a task to another kanban column through PATCH /module/tasks asked for the right to delete
// tasks. The column of a task is a kanban matter: kanban_can_manage decides it, as it does in the web app.
// The owner calls the API with tokens narrowed to a set of permissions. Needs the vitest PostgreSQL.

const port = 1873;
const PASSWORD = 'user1!#Q';
const READ_PERMISSIONS: GoalPermissionType[] = [
    GoalPermissions.GOAL_CAN_WATCH_CONTENT,
    GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    GoalPermissions.TASKS_CAN_WATCH_DETAILS,
    GoalPermissions.KANBAN_CAN_VIEW,
];

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): TaskKanbanColumnSpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let owner: TaskKanbanColumnSpecAuth;
let email = '';
let goalId = 0;
let firstColumnId = 0;
let secondColumnId = 0;
const tokenIds: number[] = [];

async function createColumn(name: string): Promise<number> {
    const response = await api.post('/module/kanban/add-status', { goalId, name }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createTaskInFirstColumn(): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description: 'kanban column task', statusId: firstColumnId }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function tokenWith(permissions: GoalPermissionType[]): Promise<TaskKanbanColumnSpecAuth> {
    const response = await api.post(
        '/module/api-tokens',
        {
            name: `kanban-column-${Date.now()}-${tokenIds.length}`,
            allowedPermissions: [...READ_PERMISSIONS, ...permissions],
            allowedGoalIds: [goalId],
        },
        owner,
    );
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return bearer(response.data.response.token);
}

const move = (args: TaskKanbanColumnSpecMoveArgs) => api.patch('/module/tasks', { id: args.taskId, statusId: args.statusId }, args.auth);

async function columnOf(taskId: number): Promise<number | null> {
    const [row] = await db().select({ statusId: TasksSchema.statusId }).from(TasksSchema).where(eq(TasksSchema.id, taskId));
    return row?.statusId ?? null;
}

describe('kanban column of a task: PATCH /module/tasks', () => {
    beforeAll(async () => {
        server = new App(port).listen();

        email = `${Date.now()}kanban-column@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(email, true);
        if (!user) throw new Error(`registered user ${email} not found`);
        const confirm = await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
        expect(confirm.status).toBe(200);
        const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = bearer(login.data.access);

        const goal = await api.post('/module/goals', { name: `kanban-column-${Date.now()}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;
        firstColumnId = await createColumn('first');
        secondColumnId = await createColumn('second');
    }, 60_000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(UsersSchema).where(eq(UsersSchema.email, email));
        server?.close();
    });

    it('moves the task with kanban_can_manage and without the right to delete tasks', async () => {
        const taskId = await createTaskInFirstColumn();
        const auth = await tokenWith([GoalPermissions.KANBAN_CAN_MANAGE, GoalPermissions.TASKS_CAN_EDIT_STATUS]);

        const response = await move({ auth, taskId, statusId: secondColumnId });

        expect(response.status).toBe(200);
        expect(response.data.response.statusId).toBe(secondColumnId);
        expect(await columnOf(taskId)).toBe(secondColumnId);
    });

    it('refuses the move without kanban_can_manage, even with the right to delete tasks', async () => {
        const taskId = await createTaskInFirstColumn();
        const auth = await tokenWith([GoalPermissions.TASKS_CAN_DELETE, GoalPermissions.TASKS_CAN_EDIT_STATUS]);

        const response = await move({ auth, taskId, statusId: secondColumnId });

        expect(response.status).toBe(403);
        expect(response.data).toBe(`You do not have permission to ${GoalPermissions.KANBAN_CAN_MANAGE}`);
        expect(await columnOf(taskId)).toBe(firstColumnId);
    });

    it('changes the place of the task inside a column with kanban_can_manage alone', async () => {
        const taskId = await createTaskInFirstColumn();
        const auth = await tokenWith([GoalPermissions.KANBAN_CAN_MANAGE]);

        const response = await api.patch('/module/tasks', { id: taskId, kanbanOrder: 123456 }, auth);

        expect(response.status).toBe(200);
        expect(await columnOf(taskId)).toBe(firstColumnId);
    });
});
