import axios from 'axios';
import { eq } from 'drizzle-orm';
import type http from 'http';
import { TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions, type GoalPermissionType } from '../../../types/auth.types';
import AuthModel from '../../auth/AuthModel';
import type { TaskMoveResultDto } from '../task-move.types';
import type {
    TaskMoveHiddenSpecAuth,
    TaskMoveHiddenSpecMoveArgs,
    TaskMoveHiddenSpecSecretTask,
} from './TaskMoveHiddenFields.integration.spec.types';

// cve-18: moving a task to another project copied (or moved) the note, the priority and the subtasks the user
// may not see in the source project. A restricted member is played by an owner token without those rights.
// Needs the vitest PostgreSQL.

const port = 1879;
const PASSWORD = 'user1!#Q';
const SECRET_NOTE = '<p>SECRET-NOTE-94</p>';
const SUB_NOTE = '<p>SUB-NOTE</p>';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): TaskMoveHiddenSpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let owner: TaskMoveHiddenSpecAuth;
let email = '';
let sourceGoalId = 0;
let targetGoalId = 0;
const tokenIds: number[] = [];

async function createGoal(name: string): Promise<number> {
    const response = await api.post('/module/goals', { name: `${name}-${Date.now()}` }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createSecretTask(): Promise<TaskMoveHiddenSpecSecretTask> {
    const root = await api.post('/module/tasks', { goalId: sourceGoalId, description: 'Visible title', note: SECRET_NOTE, priorityId: 3 }, owner);
    expect(root.status).toBe(200);
    const subtask = await api.post(
        '/module/tasks',
        { goalId: sourceGoalId, description: 'SECRET-SUBTASK-94', note: SUB_NOTE, parentId: root.data.response.id },
        owner,
    );
    expect(subtask.status).toBe(200);
    return { root: root.data.response.id, subtask: subtask.data.response.id };
}

async function tokenWithout(excluded: GoalPermissionType[]): Promise<TaskMoveHiddenSpecAuth> {
    const allowedPermissions = Object.values(GoalPermissions).filter((p) => !excluded.includes(p));
    const response = await api.post(
        '/module/api-tokens',
        { name: `move-hidden-${Date.now()}-${tokenIds.length}`, allowedPermissions, allowedGoalIds: [sourceGoalId, targetGoalId] },
        owner,
    );
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return bearer(response.data.response.token);
}

async function move(args: TaskMoveHiddenSpecMoveArgs): Promise<TaskMoveResultDto> {
    const response = await api.post('/module/tasks/move', { taskId: args.taskId, targetGoalId }, args.auth);
    expect(response.status).toBe(200);
    return response.data.response as TaskMoveResultDto;
}

async function row(id: number) {
    const [task] = await db().select().from(TasksSchema).where(eq(TasksSchema.id, id));
    return task;
}

const childrenOf = (id: number) => db().select().from(TasksSchema).where(eq(TasksSchema.parentId, id));

describe('moving a task with content the user may not see (cve-18)', () => {
    beforeAll(async () => {
        server = new App(port).listen();

        email = `${Date.now()}move-hidden@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(email, true);
        if (!user) throw new Error(`registered user ${email} not found`);
        expect((await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`)).status).toBe(200);
        const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = bearer(login.data.access);

        sourceGoalId = await createGoal('move-hidden-source');
        targetGoalId = await createGoal('move-hidden-target');
    }, 60_000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        for (const goalId of [sourceGoalId, targetGoalId]) await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(UsersSchema).where(eq(UsersSchema.email, email));
        server?.close();
    });

    it('a copy made without the right to delete takes neither the hidden note, the priority nor the subtasks', async () => {
        const task = await createSecretTask();
        const auth = await tokenWithout([
            GoalPermissions.TASKS_CAN_DELETE,
            GoalPermissions.TASK_CAN_WATCH_NOTE,
            GoalPermissions.TASKS_CAN_WATCH_PRIORITY,
            GoalPermissions.TASKS_CAN_WATCH_SUBTASKS,
        ]);

        const result = await move({ taskId: task.root, auth });
        expect(result.mode).toBe('copy');

        const copy = await row(result.taskId);
        expect(copy.goalId).toBe(targetGoalId);
        expect(copy.description).toBe('Visible title');
        expect(copy.note).toBeNull();
        expect(copy.priorityId).toBeNull();
        expect(await childrenOf(result.taskId)).toHaveLength(0);

        const original = await row(task.root);
        expect(original.goalId).toBe(sourceGoalId);
        expect(original.note).toBe(SECRET_NOTE);
        expect(original.priorityId).toBe(3);
        expect((await row(task.subtask)).parentId).toBe(task.root);
    });

    it('turns a move into a copy when the task holds a note the user may not read', async () => {
        const task = await createSecretTask();
        const auth = await tokenWithout([GoalPermissions.TASK_CAN_WATCH_NOTE]);

        const result = await move({ taskId: task.root, auth });
        expect(result.mode).toBe('copy');

        const copy = await row(result.taskId);
        expect(copy.note).toBeNull();
        expect(copy.priorityId).toBe(3);
        const copiedSubtasks = await childrenOf(result.taskId);
        expect(copiedSubtasks).toHaveLength(1);
        expect(copiedSubtasks[0].note).toBeNull();

        expect((await row(task.root)).goalId).toBe(sourceGoalId);
        expect((await row(task.root)).note).toBe(SECRET_NOTE);
    });

    it('turns a move into a copy when the user may not see the subtasks', async () => {
        const task = await createSecretTask();
        const auth = await tokenWithout([GoalPermissions.TASKS_CAN_WATCH_SUBTASKS]);

        const preview = await api.get(`/module/tasks/${task.root}/move-preview?targetGoalId=${targetGoalId}`, auth);
        expect(preview.status).toBe(200);
        expect(preview.data.response.mode).toBe('copy');
        expect(preview.data.response.leftBehind.subtasks).toBe(0);

        const result = await move({ taskId: task.root, auth });
        expect(result.mode).toBe('copy');
        expect(await childrenOf(result.taskId)).toHaveLength(0);
        expect((await row(task.subtask)).parentId).toBe(task.root);
    });

    it('still moves a task whose hidden note is empty', async () => {
        const created = await api.post('/module/tasks', { goalId: sourceGoalId, description: 'plain task' }, owner);
        expect(created.status).toBe(200);
        const auth = await tokenWithout([GoalPermissions.TASK_CAN_WATCH_NOTE]);

        const result = await move({ taskId: created.data.response.id, auth });
        expect(result.mode).toBe('move');
        expect((await row(created.data.response.id)).goalId).toBe(targetGoalId);
    });

    it('moves everything for a user who may see it all', async () => {
        const task = await createSecretTask();

        const result = await move({ taskId: task.root, auth: owner });
        expect(result.mode).toBe('move');

        const moved = await row(task.root);
        expect(moved.goalId).toBe(targetGoalId);
        expect(moved.note).toBe(SECRET_NOTE);
        expect(moved.priorityId).toBe(3);
        expect((await row(task.subtask)).goalId).toBe(targetGoalId);
    });
});
