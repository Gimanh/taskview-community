import axios from 'axios';
import { and, count, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, TasksAssigneeSchema, TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { eventBus } from '../../../core/EventBus';
import { Database } from '../../../modules/db';
import { $logger } from '../../../modules/logget';
import AuthModel from '../../auth/AuthModel';
import { TASK_BULK_MAX_TASKS, type TaskBulkResult } from '../task-bulk.types';
import type {
    TaskBulkLoadSpecAuth,
    TaskBulkLoadSpecPoolStats,
    TaskBulkLoadSpecReport,
    TaskBulkLoadSpecStage,
} from './TaskBulkLoad.integration.spec.types';

// 1500 tasks changed at once: the selection is cut into requests of 100 that are all sent at the same moment,
// with the real listeners at work (notifications, webhooks, automations, realtime, recurrence, messaging).
// The run checks that nothing is lost or left half done, that the connection pool is not held hostage and that
// another request is still served meanwhile, and prints the timings. Needs the vitest PostgreSQL.

const port = 1853;
const PASSWORD = 'user1!#Q';
const TASKS = 1500;
const DEADLINE = '2027-09-15';
const PROBE_INTERVAL_MS = 50;
const POOL_SAMPLE_MS = 5;
const PROBE_LIMIT_MS = 3000;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const pool = () => (db() as unknown as { $client: TaskBulkLoadSpecPoolStats }).$client;

let server: http.Server;
let owner: TaskBulkLoadSpecAuth;
let ownerEmail = '';
let goalId = 0;
let statusId = 0;
let listId = 0;
let memberId = 0;
let taskIds: number[] = [];
const reports: TaskBulkLoadSpecReport[] = [];

async function countTasks(condition: ReturnType<typeof and>): Promise<number> {
    const [row] = await db().select({ total: count() }).from(TasksSchema).where(and(eq(TasksSchema.goalId, goalId), condition));
    return row.total;
}

async function runStage(stage: TaskBulkLoadSpecStage): Promise<TaskBulkLoadSpecReport> {
    const emitted = vi.spyOn(eventBus, 'emitAndWait');
    const errors = vi.spyOn($logger, 'error');
    const eventsOfStage = () => emitted.mock.calls.filter(([name]) => name === stage.event).length;

    let poolPeakConnections = 0;
    let poolPeakWaiting = 0;
    const poolSampler = setInterval(() => {
        poolPeakConnections = Math.max(poolPeakConnections, pool().totalCount);
        poolPeakWaiting = Math.max(poolPeakWaiting, pool().waitingCount);
    }, POOL_SAMPLE_MS);

    const probeTimes: number[] = [];
    const probeStatuses: number[] = [];
    let probing = true;
    const probe = (async () => {
        while (probing) {
            const started = performance.now();
            const response = await api.get('/module/goals', owner);
            probeTimes.push(performance.now() - started);
            probeStatuses.push(response.status);
            await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
        }
    })();

    const chunks: number[][] = [];
    for (let from = 0; from < taskIds.length; from += TASK_BULK_MAX_TASKS) chunks.push(taskIds.slice(from, from + TASK_BULK_MAX_TASKS));

    const started = performance.now();
    const requestTimes: number[] = [];
    const responses = await Promise.all(
        chunks.map(async (chunk) => {
            const sent = performance.now();
            const response = await api.post<{ response: TaskBulkResult }>('/module/tasks/bulk', { taskIds: chunk, operation: stage.operation() }, owner);
            requestTimes.push(performance.now() - sent);
            return response;
        })
    );
    const respondedInMs = performance.now() - started;

    try {
        expect(responses.map((response) => response.status)).toEqual(chunks.map(() => 200));
        const results = responses.map((response) => response.data.response);
        expect([...new Set(results.flatMap((result) => result.skipped).map((skip) => skip.reason))]).toEqual([]);
        expect(results.flatMap((result) => result.skipped)).toEqual([]);
        expect(results.reduce((sum, result) => sum + result.updated.length + result.deleted.length, 0)).toBe(TASKS);
        expect(await stage.countDone()).toBe(TASKS);

        // every task gets its event, and every handler of every event comes to an end
        await vi.waitFor(() => expect(eventsOfStage()).toBe(TASKS), { timeout: 120_000, interval: 50 });
        await Promise.all(emitted.mock.results.map((result) => result.value));
        const eventsHandledInMs = performance.now() - started;

        probing = false;
        await probe;
        expect(probeStatuses.every((status) => status === 200)).toBe(true);
        expect(errors.mock.calls.map((call) => String(call[1] ?? call[0]))).toEqual([]);

        return {
            stage: stage.name,
            requests: chunks.length,
            respondedInMs: Math.round(respondedInMs),
            slowestRequestMs: Math.round(Math.max(...requestTimes)),
            eventsHandledInMs: Math.round(eventsHandledInMs),
            poolPeakConnections,
            poolPeakWaiting,
            probeRequests: probeTimes.length,
            probeSlowestMs: Math.round(Math.max(...probeTimes)),
            loggedErrors: errors.mock.calls.length,
            ...(stage.inspect ? await stage.inspect() : {}),
        };
    } finally {
        probing = false;
        clearInterval(poolSampler);
        await probe;
        emitted.mockRestore();
        errors.mockRestore();
    }
}

const STAGES: TaskBulkLoadSpecStage[] = [
    {
        name: 'priority',
        operation: () => ({ type: 'priority', priorityId: 3 }),
        event: 'task.updated',
        countDone: () => countTasks(eq(TasksSchema.priorityId, 3)),
    },
    {
        name: 'deadline with a time',
        operation: () => ({ type: 'deadline', endDate: DEADLINE, endTime: '16:30' }),
        event: 'task.updated',
        countDone: () => countTasks(and(eq(TasksSchema.endDate, DEADLINE), isNotNull(TasksSchema.endTime))),
    },
    {
        name: 'list',
        operation: () => ({ type: 'list', goalListId: listId }),
        event: 'task.updated',
        countDone: () => countTasks(eq(TasksSchema.goalListId, listId)),
    },
    {
        name: 'kanban column',
        operation: () => ({ type: 'status', statusId }),
        event: 'task.updated',
        countDone: () => countTasks(eq(TasksSchema.statusId, statusId)),
        inspect: async () => {
            const [row] = await db()
                .select({ places: sql<number>`count(distinct ${TasksSchema.kanbanOrder})::int` })
                .from(TasksSchema)
                .where(eq(TasksSchema.statusId, statusId));
            return { distinctKanbanPlaces: row.places };
        },
    },
    {
        name: 'assign a member',
        operation: () => ({ type: 'assignees', mode: 'add', userIds: [memberId] }),
        event: 'task.assigneesChanged',
        countDone: async () => {
            const [row] = await db()
                .select({ total: count() })
                .from(TasksAssigneeSchema)
                .innerJoin(TasksSchema, eq(TasksSchema.id, TasksAssigneeSchema.taskId))
                .where(and(eq(TasksSchema.goalId, goalId), eq(TasksAssigneeSchema.collabUserId, memberId)));
            return row.total;
        },
    },
    {
        name: 'mark as done',
        operation: () => ({ type: 'complete', complete: true }),
        event: 'task.updated',
        countDone: () => countTasks(and(eq(TasksSchema.complete, true), isNotNull(TasksSchema.dateComplete))),
    },
    {
        name: 'clear the deadline',
        operation: () => ({ type: 'deadline', endDate: null }),
        event: 'task.updated',
        countDone: () => countTasks(and(isNull(TasksSchema.endDate), isNull(TasksSchema.endTime))),
    },
    {
        name: 'delete',
        operation: () => ({ type: 'delete' }),
        event: 'task.deleted',
        countDone: async () => TASKS - (await countTasks(isNotNull(TasksSchema.id))),
    },
];

describe(`POST /module/tasks/bulk: ${TASKS} tasks at once (integration)`, () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        ownerEmail = `${Date.now()}bulk-load@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email: ownerEmail, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(ownerEmail, true);
        if (!user) throw new Error('registered user not found');
        await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
        const login = await api.post('/module/auth/login', { login: ownerEmail, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = { headers: { Authorization: `Bearer ${login.data.access}` } };

        goalId = (await api.post('/module/goals', { name: `bulk-load-${Date.now()}` }, owner)).data.response.id;
        listId = (await api.post('/module/goal_lists', { name: 'bulk load list', goalId }, owner)).data.response.id;
        statusId = (await api.post('/module/kanban/add-status', { goalId, name: 'bulk load column' }, owner)).data.response.id;
        memberId = (await api.get(`/module/collaboration/${goalId}`, owner)).data.response[0].id;

        const rows = Array.from({ length: TASKS }, (_, index) => ({
            goalId,
            creatorId: login.data.userData.id as number,
            description: `bulk load task ${index + 1}`,
        }));
        const inserted = await db().insert(TasksSchema).values(rows).returning({ id: TasksSchema.id });
        taskIds = inserted.map((row) => row.id);
        expect(taskIds).toHaveLength(TASKS);
    }, 120_000);

    afterAll(async () => {
        console.table(reports);
        if (goalId) await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(CollaborationUsersSchema).where(eq(CollaborationUsersSchema.email, ownerEmail));
        await db().delete(UsersSchema).where(eq(UsersSchema.email, ownerEmail));
        server?.close();
    }, 60_000);

    it.each(STAGES)('$name: every task is changed, every event is handled and other requests keep being served', async (stage) => {
        const report = await runStage(stage);
        reports.push(report);

        expect(report.loggedErrors).toBe(0);
        expect(report.probeSlowestMs).toBeLessThan(PROBE_LIMIT_MS);
        // parallel requests must not hand out the same place in a kanban column (it is unique per column)
        expect(report.distinctKanbanPlaces ?? TASKS).toBe(TASKS);
    }, 300_000);
});
