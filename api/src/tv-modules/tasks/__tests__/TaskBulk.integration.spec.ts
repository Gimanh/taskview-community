import axios from 'axios';
import type http from 'http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import AuthModel from '../../auth/AuthModel';
import type { TaskBulkResult } from '../task-bulk.types';
import type { TaskBulkSpecDatesRow, TaskBulkSpecTaskArgs } from './TaskBulk.integration.spec.types';

// POST /module/tasks/bulk through the real middleware, controller, runner, ORM and DB triggers,
// so it needs the vitest PostgreSQL (see vitest.config.ts).

const port = 1848;
const url = `http://localhost:${port}`;
const PASSWORD = 'user1!#Q';

const api = axios.create({ baseURL: url, validateStatus: () => true });
const auth = (jwt: string) => ({ headers: { Authorization: `Bearer ${jwt}` } });

let server: http.Server;
let ownerJwt = '';
let ownerEmail = '';
let strangerJwt = '';
let strangerEmail = '';
let ownerGoalId = 0;
let strangerGoalId = 0;
let strangerTaskId = 0;
let strangerListId = 0;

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

async function createGoal(jwt: string): Promise<number> {
    const response = await api.post('/module/goals', { name: `bulk-goal-${Date.now()}-${Math.random()}` }, auth(jwt));
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createTask(args: TaskBulkSpecTaskArgs): Promise<number> {
    const { jwt, ...task } = args;
    const response = await api.post('/module/tasks', { description: 'bulk task', ...task }, auth(jwt));
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function ownerTasks(count: number): Promise<number[]> {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) ids.push(await createTask({ jwt: ownerJwt, goalId: ownerGoalId }));
    return ids;
}

async function createList(jwt: string, goalId: number): Promise<number> {
    const response = await api.post('/module/goal_lists', { name: `bulk-list-${Date.now()}`, goalId }, auth(jwt));
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function bulk(jwt: string, body: unknown) {
    return api.post<{ response: TaskBulkResult }>('/module/tasks/bulk', body, auth(jwt));
}

async function datesRow(id: number): Promise<TaskBulkSpecDatesRow> {
    const result = await Database.getInstance().query<TaskBulkSpecDatesRow>(
        `SELECT goal_id, description, priority_id, complete, goal_list_id, status_id,
                start_date::text, end_date::text, start_time::text, end_time::text
         FROM tasks.tasks WHERE id = $1`,
        [id],
    );
    return result.rows[0];
}

describe('POST /module/tasks/bulk (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        ownerEmail = `${Date.now()}bulk-owner@mail.dest`;
        strangerEmail = `${Date.now()}bulk-stranger@mail.dest`;
        ownerJwt = await registerAndLogin(ownerEmail);
        strangerJwt = await registerAndLogin(strangerEmail);

        ownerGoalId = await createGoal(ownerJwt);
        strangerGoalId = await createGoal(strangerJwt);
        strangerTaskId = await createTask({ jwt: strangerJwt, goalId: strangerGoalId });
        strangerListId = await createList(strangerJwt, strangerGoalId);
    }, 30_000);

    afterAll(async () => {
        if (ownerGoalId) await api.delete('/module/goals', { ...auth(ownerJwt), data: { goalId: ownerGoalId } });
        if (strangerGoalId) await api.delete('/module/goals', { ...auth(strangerJwt), data: { goalId: strangerGoalId } });
        await Database.getInstance().query('DELETE FROM tv_auth.users WHERE email = ANY($1)', [[ownerEmail, strangerEmail]]);
        server?.close();
    });

    it('requires authentication', async () => {
        const response = await api.post('/module/tasks/bulk', { taskIds: [1], operation: { type: 'delete' } });
        expect(response.status).toBe(401);
    });

    it('rejects malformed requests', async () => {
        const [taskId] = await ownerTasks(1);
        const tooMany = Array.from({ length: 101 }, (_, index) => index + 1);

        expect((await bulk(ownerJwt, { taskIds: [], operation: { type: 'delete' } })).status).toBe(400);
        expect((await bulk(ownerJwt, { taskIds: tooMany, operation: { type: 'delete' } })).status).toBe(400);
        expect((await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'rename', description: 'x' } })).status).toBe(400);
        expect((await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'deadline', endDate: '2026-02-30' } })).status).toBe(400);
        expect((await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'priority', priorityId: 9 } })).status).toBe(400);
        expect((await datesRow(taskId)).end_date).toBeNull();
    });

    it('sets one deadline on every task and returns the updated tasks', async () => {
        const taskIds = await ownerTasks(3);

        const response = await bulk(ownerJwt, { taskIds, operation: { type: 'deadline', endDate: '2027-03-15', endTime: '14:30' } });

        expect(response.status).toBe(200);
        const result = response.data.response;
        expect(result.updated.map((task) => task.id).sort()).toEqual([...taskIds].sort());
        expect(result.skipped).toEqual([]);
        expect(result.deleted).toEqual([]);
        for (const taskId of taskIds) {
            const row = await datesRow(taskId);
            expect(row.end_date).toBe('2027-03-15');
            expect(row.end_time.slice(0, 5)).toBe('14:30');
        }
    });

    it('keeps a start that fits the new deadline and drops one that would come after it', async () => {
        const fits = await createTask({ jwt: ownerJwt, goalId: ownerGoalId, startDate: '2027-03-01', endDate: '2027-03-20' });
        const after = await createTask({ jwt: ownerJwt, goalId: ownerGoalId, startDate: '2027-03-12', endDate: '2027-03-20' });

        const response = await bulk(ownerJwt, { taskIds: [fits, after], operation: { type: 'deadline', endDate: '2027-03-10' } });

        expect(response.status).toBe(200);
        expect(await datesRow(fits)).toMatchObject({ start_date: '2027-03-01', end_date: '2027-03-10', end_time: null });
        expect(await datesRow(after)).toMatchObject({ start_date: null, end_date: '2027-03-10' });
    });

    it('removes the whole schedule when the deadline is cleared', async () => {
        const taskId = await createTask({
            jwt: ownerJwt, goalId: ownerGoalId, startDate: '2027-03-01', startTime: '09:00', endDate: '2027-03-02', endTime: '10:00',
        });

        const response = await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'deadline', endDate: null } });

        expect(response.status).toBe(200);
        expect(await datesRow(taskId)).toMatchObject({ start_date: null, start_time: null, end_date: null, end_time: null });
    });

    it('changes priority, completion and list', async () => {
        const taskIds = await ownerTasks(2);
        const listId = await createList(ownerJwt, ownerGoalId);

        expect((await bulk(ownerJwt, { taskIds, operation: { type: 'priority', priorityId: 3 } })).status).toBe(200);
        expect((await bulk(ownerJwt, { taskIds, operation: { type: 'complete', complete: true } })).status).toBe(200);
        expect((await bulk(ownerJwt, { taskIds, operation: { type: 'list', goalListId: listId } })).status).toBe(200);

        for (const taskId of taskIds) {
            const row = await datesRow(taskId);
            expect(row.priority_id).toBe(3);
            expect(row.complete).toBe(true);
            expect(row.goal_list_id).toBe(listId);
        }
    });

    it('moves tasks into a kanban column of the project', async () => {
        const taskIds = await ownerTasks(2);
        const column = await api.post('/module/kanban/add-status', { goalId: ownerGoalId, name: `bulk-${Date.now()}` }, auth(ownerJwt));
        expect(column.status).toBe(200);
        const statusId = column.data.response.id as number;

        const response = await bulk(ownerJwt, { taskIds, operation: { type: 'status', statusId } });

        expect(response.status).toBe(200);
        expect(response.data.response.updated).toHaveLength(2);
        for (const taskId of taskIds) expect((await datesRow(taskId)).status_id).toBe(statusId);
    });

    it('skips a list that belongs to another project', async () => {
        const [taskId] = await ownerTasks(1);

        const response = await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'list', goalListId: strangerListId } });

        expect(response.status).toBe(200);
        expect(response.data.response.updated).toEqual([]);
        expect(response.data.response.skipped).toEqual([{ taskId, reason: 'invalid' }]);
        expect((await datesRow(taskId)).goal_list_id).not.toBe(strangerListId);
    });

    it("skips other people's and missing tasks without telling them apart, and still updates the rest", async () => {
        const [own] = await ownerTasks(1);
        const missing = 2147483600;

        const response = await bulk(ownerJwt, {
            taskIds: [own, strangerTaskId, missing, own],
            operation: { type: 'priority', priorityId: 2 },
        });

        expect(response.status).toBe(200);
        const result = response.data.response;
        expect(result.updated.map((task) => task.id)).toEqual([own]);
        expect(result.skipped).toEqual([
            { taskId: strangerTaskId, reason: 'forbidden' },
            { taskId: missing, reason: 'forbidden' },
        ]);
        expect((await datesRow(strangerTaskId)).priority_id).not.toBe(2);
    });

    it("does not delete or reassign other people's tasks", async () => {
        const removal = await bulk(ownerJwt, { taskIds: [strangerTaskId], operation: { type: 'delete' } });
        const assignment = await bulk(ownerJwt, { taskIds: [strangerTaskId], operation: { type: 'assignees', mode: 'add', userIds: [1] } });

        expect(removal.data.response).toEqual({ updated: [], deleted: [], skipped: [{ taskId: strangerTaskId, reason: 'forbidden' }] });
        expect(assignment.data.response.skipped).toEqual([{ taskId: strangerTaskId, reason: 'forbidden' }]);
        expect(await datesRow(strangerTaskId)).toBeDefined();
    });

    it('ignores undeclared keys injected into the operation', async () => {
        const [taskId] = await ownerTasks(1);

        const response = await bulk(ownerJwt, {
            taskIds: [taskId],
            operation: { type: 'priority', priorityId: 3, goalId: strangerGoalId, description: 'injected', creatorId: 1 },
        });

        expect(response.status).toBe(200);
        const row = await datesRow(taskId);
        expect(row.priority_id).toBe(3);
        expect(row.goal_id).toBe(ownerGoalId);
        expect(row.description).toBe('bulk task');
    });

    it('adds and removes assignees, keeping the ones that were not named', async () => {
        const invited = await api.post('/module/collaboration', { goalId: ownerGoalId, email: strangerEmail }, auth(ownerJwt));
        expect(invited.status).toBe(200);
        const memberId = invited.data.response.id as number;
        const taskIds = await ownerTasks(2);

        const added = await bulk(ownerJwt, { taskIds, operation: { type: 'assignees', mode: 'add', userIds: [memberId] } });
        expect(added.status).toBe(200);
        expect(added.data.response.updated).toHaveLength(2);
        for (const task of added.data.response.updated) expect(task.assignedUsers).toEqual([memberId]);

        const again = await bulk(ownerJwt, { taskIds, operation: { type: 'assignees', mode: 'add', userIds: [memberId] } });
        for (const task of again.data.response.updated) expect(task.assignedUsers).toEqual([memberId]);

        const removed = await bulk(ownerJwt, { taskIds: [taskIds[0]], operation: { type: 'assignees', mode: 'remove', userIds: [memberId] } });
        expect(removed.data.response.updated[0].assignedUsers).toEqual([]);

        const untouched = await api.get(`/module/tasks/${taskIds[1]}`, auth(ownerJwt));
        expect(untouched.data.response.assignedUsers).toEqual([memberId]);
    });

    it('does not assign a person who is not in the project', async () => {
        const [taskId] = await ownerTasks(1);
        const outsider = 2147483600;

        const response = await bulk(ownerJwt, { taskIds: [taskId], operation: { type: 'assignees', mode: 'add', userIds: [outsider] } });

        expect(response.status).toBe(200);
        expect(response.data.response.skipped).toEqual([{ taskId, reason: 'invalid' }]);
    });

    it('deletes the selected tasks', async () => {
        const taskIds = await ownerTasks(2);

        const response = await bulk(ownerJwt, { taskIds, operation: { type: 'delete' } });

        expect(response.status).toBe(200);
        expect(response.data.response.deleted.sort()).toEqual([...taskIds].sort());
        expect(response.data.response.updated).toEqual([]);
        for (const taskId of taskIds) expect(await datesRow(taskId)).toBeUndefined();
    });
});
