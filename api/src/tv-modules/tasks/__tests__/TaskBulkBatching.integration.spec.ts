import axios from 'axios';
import { asc, eq, inArray } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { eventBus } from '../../../core/EventBus';
import { GoalPermissionsRepository } from '../../../core/GoalPermissionsRepository';
import { Database } from '../../../modules/db';
import AuthModel from '../../auth/AuthModel';
import { TaskBulkRepository } from '../TaskBulkRepository';
import { TasksRepository } from '../TasksRepository';
import type { TaskBulkResult } from '../task-bulk.types';
import type {
    TaskBulkBatchingSpecAuth,
    TaskBulkBatchingSpecCalls,
    TaskBulkBatchingSpecCountArgs,
    TaskBulkBatchingSpecOperationCase,
    TaskBulkBatchingSpecRunArgs,
    TaskBulkBatchingSpecTaskArgs,
} from './TaskBulkBatching.integration.spec.types';

// The bulk endpoint works on sets: the number of queries must not depend on how many tasks are selected, while
// every task still gets the event a single edit would emit. Needs the vitest PostgreSQL (see vitest.config.ts).

const port = 1852;
const PASSWORD = 'user1!#Q';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;

let server: http.Server;
let owner: TaskBulkBatchingSpecAuth;
let ownerEmail = '';
let ownerUserId = 0;
let goalId = 0;
let otherGoalId = 0;
let listId = 0;
let statusId = 0;
let memberId = 0;

async function createTask(args: TaskBulkBatchingSpecTaskArgs): Promise<number> {
    const response = await api.post('/module/tasks', { description: 'bulk batching task', ...args }, owner);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

async function createTasks(count: number): Promise<number[]> {
    const ids: number[] = [];
    for (let index = 0; index < count; index++) ids.push(await createTask({ goalId }));
    return ids;
}

async function bulk(args: TaskBulkBatchingSpecRunArgs): Promise<TaskBulkResult> {
    const response = await api.post('/module/tasks/bulk', args, owner);
    expect(response.status).toBe(200);
    return response.data.response as TaskBulkResult;
}

const BULK_QUERIES = ['fetchRows', 'fetchTasks', 'updateFields', 'updateStatus', 'fetchAssignees', 'addAssignees', 'removeAssignees', 'deleteTasks'] as const;
const SINGLE_TASK_QUERIES = ['updateTask', 'fetchTaskByIdNew', 'fetchSubtasks', 'toggleTaskUsers', 'deleteTaskNew', 'fetchTaskAssignee'] as const;

// Counts the calls of the set-based queries and of the queries a single edit makes per task. Listeners
// (notifications, webhooks, realtime...) are silenced: their work per event is not part of the bulk operation.
async function queryCallsFor(args: TaskBulkBatchingSpecCountArgs): Promise<TaskBulkBatchingSpecCalls> {
    vi.spyOn(eventBus, 'emit').mockImplementation(() => undefined);
    vi.spyOn(eventBus, 'emitAndWait').mockResolvedValue(undefined);
    const taskIds = await createTasks(args.size);
    const bulkQueries = BULK_QUERIES.map((method) => vi.spyOn(TaskBulkRepository.prototype, method));
    const singleQueries = [
        ...SINGLE_TASK_QUERIES.map((method) => vi.spyOn(TasksRepository.prototype, method)),
        vi.spyOn(GoalPermissionsRepository.prototype, 'getGoalIdForTask'),
    ];
    try {
        const result = await bulk({ taskIds, operation: args.operation() });
        expect(result.skipped).toEqual([]);
        expect(result.updated.length + result.deleted.length).toBe(args.size);
        const calls = (spies: { mock: { calls: unknown[] } }[]) => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
        return { setBased: calls(bulkQueries), perTask: calls(singleQueries) };
    } finally {
        vi.restoreAllMocks();
    }
}

const OPERATIONS: TaskBulkBatchingSpecOperationCase[] = [
    { name: 'deadline', operation: () => ({ type: 'deadline', endDate: '2027-08-01', endTime: '10:00' }) },
    { name: 'priority', operation: () => ({ type: 'priority', priorityId: 2 }) },
    { name: 'completion', operation: () => ({ type: 'complete', complete: true }) },
    { name: 'kanban column', operation: () => ({ type: 'status', statusId }) },
    { name: 'list', operation: () => ({ type: 'list', goalListId: listId }) },
    { name: 'assignees', operation: () => ({ type: 'assignees', mode: 'add', userIds: [memberId] }) },
    { name: 'delete', operation: () => ({ type: 'delete' }) },
];

describe('POST /module/tasks/bulk: set-based processing (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        ownerEmail = `${Date.now()}bulk-batching@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email: ownerEmail, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(ownerEmail, true);
        if (!user) throw new Error('registered user not found');
        await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
        const login = await api.post('/module/auth/login', { login: ownerEmail, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = { headers: { Authorization: `Bearer ${login.data.access}` } };
        ownerUserId = login.data.userData.id;

        goalId = (await api.post('/module/goals', { name: `bulk-batching-${Date.now()}` }, owner)).data.response.id;
        otherGoalId = (await api.post('/module/goals', { name: `bulk-batching-other-${Date.now()}` }, owner)).data.response.id;
        listId = (await api.post('/module/goal_lists', { name: 'bulk batching list', goalId }, owner)).data.response.id;
        statusId = (await api.post('/module/kanban/add-status', { goalId, name: 'bulk batching column' }, owner)).data.response.id;

        const members = await api.get(`/module/collaboration/${goalId}`, owner);
        expect(members.status).toBe(200);
        memberId = members.data.response[0].id;
    }, 60_000);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        for (const id of [goalId, otherGoalId]) await api.delete('/module/goals', { ...owner, data: { goalId: id } });
        await db().delete(CollaborationUsersSchema).where(eq(CollaborationUsersSchema.email, ownerEmail));
        await db().delete(UsersSchema).where(eq(UsersSchema.email, ownerEmail));
        server?.close();
    });

    it.each(OPERATIONS)('$name: runs the same few set-based queries for 3 tasks and for 40, and none per task', async ({ operation }) => {
        const few = await queryCallsFor({ size: 3, operation });
        const many = await queryCallsFor({ size: 40, operation });

        expect(many).toEqual(few);
        expect(many.perTask).toBe(0);
        expect(many.setBased).toBeGreaterThan(0);
        expect(many.setBased).toBeLessThanOrEqual(4);
    }, 30_000);

    it('emits one task.updated per task with the fields that were written', async () => {
        const taskIds = await createTasks(3);
        const emit = vi.spyOn(eventBus, 'emitAndWait');
        const sent = () => emit.mock.calls.filter(([name]) => name === 'task.updated').map(([, data]) => data as { task: { id: number; endDate: string }; changes: unknown; initiatorId: number });

        await bulk({ taskIds, operation: { type: 'deadline', endDate: '2027-08-02' } });

        // events leave after the response, one at a time
        await vi.waitFor(() => expect(sent()).toHaveLength(taskIds.length));
        const events = sent();
        expect(events.map((event) => event.task.id)).toEqual(taskIds);
        for (const event of events) {
            expect(event.changes).toEqual({ endDate: '2027-08-02', endTime: null });
            expect(String(event.task.endDate).slice(0, 10)).toBe('2027-08-02');
            expect(event.initiatorId).toBe(ownerUserId);
        }
    });

    it('emits task.deleted for every deleted task and task.assigneesChanged only where the assignees changed', async () => {
        const [assigned, fresh] = await createTasks(2);
        await bulk({ taskIds: [assigned], operation: { type: 'assignees', mode: 'add', userIds: [memberId] } });
        const emit = vi.spyOn(eventBus, 'emitAndWait');
        const sent = (event: string) => emit.mock.calls.filter(([name]) => name === event).map(([, data]) => data);

        await bulk({ taskIds: [assigned, fresh], operation: { type: 'assignees', mode: 'add', userIds: [memberId] } });
        await vi.waitFor(() => expect(sent('task.assigneesChanged')).toHaveLength(1));
        await bulk({ taskIds: [assigned, fresh], operation: { type: 'delete' } });
        await vi.waitFor(() => expect(sent('task.deleted')).toHaveLength(2));

        expect(sent('task.assigneesChanged')).toEqual([{ taskId: fresh, userIds: [memberId], initiatorId: ownerUserId }]);
        expect(sent('task.deleted')).toEqual([
            { taskId: assigned, goalId, initiatorId: ownerUserId },
            { taskId: fresh, goalId, initiatorId: ownerUserId },
        ]);
    });

    it('puts the tasks that change column on top of it in the selected order and leaves the ones already there alone', async () => {
        const settled = await createTask({ goalId });
        await bulk({ taskIds: [settled], operation: { type: 'status', statusId } });
        const [settledBefore] = await db().select().from(TasksSchema).where(eq(TasksSchema.id, settled));
        const moving = await createTasks(3);

        await bulk({ taskIds: [...moving, settled], operation: { type: 'status', statusId } });

        const rows = await db().select().from(TasksSchema).where(inArray(TasksSchema.id, [...moving, settled])).orderBy(asc(TasksSchema.kanbanOrder));
        expect(rows.every((row) => row.statusId === statusId)).toBe(true);
        expect(new Set(rows.map((row) => row.kanbanOrder)).size).toBe(4);
        expect(rows.map((row) => row.id)).toEqual([...[...moving].reverse(), settled]);
        expect(rows.at(-1)?.kanbanOrder).toBe(settledBefore.kanbanOrder);
    });

    it('treats every project of the request on its own', async () => {
        const [inProject] = await createTasks(1);
        const inOther = await createTask({ goalId: otherGoalId });

        const result = await bulk({ taskIds: [inOther, inProject], operation: { type: 'list', goalListId: listId } });

        expect(result.updated.map((task) => task.id)).toEqual([inProject]);
        expect(result.skipped).toEqual([{ taskId: inOther, reason: 'invalid' }]);
        const [other] = await db().select().from(TasksSchema).where(eq(TasksSchema.id, inOther));
        expect(other.goalListId).not.toBe(listId);
    });

    it('returns the subtasks of every updated task, each under its own parent and in creation order', async () => {
        const [first, second, childless] = await createTasks(3);
        const firstSubs = [await createTask({ goalId, parentId: first, description: 'a1' }), await createTask({ goalId, parentId: first, description: 'a2' })];
        const secondSubs = [await createTask({ goalId, parentId: second, description: 'b1' })];

        const result = await bulk({ taskIds: [first, second, childless], operation: { type: 'priority', priorityId: 3 } });

        const subtasksOf = (taskId: number) => result.updated.find((task) => task.id === taskId)?.subtasks.map((subtask) => subtask.id);
        expect(subtasksOf(first)).toEqual(firstSubs);
        expect(subtasksOf(second)).toEqual(secondSubs);
        expect(subtasksOf(childless)).toEqual([]);
    });

    it('still lists tasks with their own subtasks, now loaded for the whole page at once', async () => {
        const parents = [await createTask({ goalId: otherGoalId, description: 'p1' }), await createTask({ goalId: otherGoalId, description: 'p2' })];
        const firstSubs = [
            await createTask({ goalId: otherGoalId, parentId: parents[0], description: 'p1-s1' }),
            await createTask({ goalId: otherGoalId, parentId: parents[0], description: 'p1-s2' }),
        ];
        const secondSubs = [await createTask({ goalId: otherGoalId, parentId: parents[1], description: 'p2-s1' })];

        const listed = await api.get('/module/tasks', {
            ...owner,
            params: { goalId: otherGoalId, componentId: -1401, page: 0, showCompleted: 0, firstNew: 1, unlimited: 'true' },
        });

        expect(listed.status).toBe(200);
        const tasks = listed.data.response as { id: number; subtasks: { id: number }[] }[];
        const subtasksOf = (taskId: number) => tasks.find((task) => task.id === taskId)?.subtasks.map((subtask) => subtask.id);
        expect(subtasksOf(parents[0])).toEqual(firstSubs);
        expect(subtasksOf(parents[1])).toEqual(secondSubs);
        expect(tasks.map((task) => task.id)).not.toContain(firstSubs[0]);
    });
});
