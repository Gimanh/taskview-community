import axios, { type AxiosResponse } from 'axios';
import { eq, inArray } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import AuthModel from '../../auth/AuthModel';
import type {
    KanbanSpecAccount,
    KanbanSpecAuth,
    KanbanSpecBoard,
    KanbanSpecColumnArgs,
    KanbanSpecDropArgs,
    KanbanSpecPlace,
    KanbanSpecTasksArgs,
} from './KanbanTasks.integration.spec.types';

// The kanban board as its user meets it: where a new task appears, where a dragged one lands, what a column
// shows page by page, and what happens when several people do it at the same moment. A column lists its tasks
// from the lowest order up, and the order of a task is unique within its column. Needs the vitest PostgreSQL.

const port = 1872;
const PASSWORD = 'user1!#Q';
const AT_ONCE = 12;
const PAGE = 20;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const emails: string[] = [];
const goalIds: number[] = [];

let server: http.Server;
let owner: KanbanSpecAccount;
let stranger: KanbanSpecAccount;

async function account(name: string): Promise<KanbanSpecAccount> {
    const email = `${Date.now()}-${name}-kanban@mail.dest`;
    emails.push(email);
    const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
    expect(registration.status).toBe(200);
    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error('registered user not found');
    await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);
    return { email, auth: { headers: { Authorization: `Bearer ${login.data.access}` } } };
}

async function board(auth: KanbanSpecAuth = owner.auth): Promise<KanbanSpecBoard> {
    const goalId: number = (await api.post('/module/goals', { name: `kanban-${Date.now()}-${goalIds.length}` }, auth)).data.response.id;
    goalIds.push(goalId);
    const statuses = (await api.post('/module/kanban/fetch-statuses', { goalId }, auth)).data.response as { id: number }[];
    expect(statuses).toHaveLength(3);
    return { goalId, columns: statuses.map((status) => status.id) };
}

async function addTasks(args: KanbanSpecTasksArgs): Promise<number[]> {
    const ids: number[] = [];
    for (let index = 0; index < args.count; index++) {
        const created = await api.post(
            '/module/tasks',
            { goalId: args.goalId, description: `kanban task ${index + 1}`, ...(args.columnId === null ? {} : { statusId: args.columnId }) },
            args.auth ?? owner.auth
        );
        expect(created.status).toBe(200);
        ids.push(created.data.response.id);
    }
    return ids;
}

async function shown(args: KanbanSpecColumnArgs): Promise<number[]> {
    const ids: number[] = [];
    let cursor: number | string | null = null;
    for (let page = 0; page < 50; page++) {
        const answer: AxiosResponse = await api.get(`/module/kanban/tasks/${args.goalId}/${args.columnId}/${cursor}`, args.auth ?? owner.auth);
        expect(answer.status).toBe(200);
        const tasks = answer.data.response.tasks as { id: number }[];
        ids.push(...tasks.map((task) => task.id));
        if (tasks.length < PAGE) return ids;
        cursor = answer.data.response.nextCursor;
    }
    throw new Error('the column does not end');
}

function drop(args: KanbanSpecDropArgs): Promise<AxiosResponse> {
    return api.patch(
        '/module/kanban/update-tasks-order-and-column',
        { goalId: args.goalId, columnId: args.columnId, taskId: args.taskId, prevTaskId: args.after ?? null, nextTaskId: args.before ?? null },
        args.auth ?? owner.auth
    );
}

async function placesOf(goalId: number): Promise<KanbanSpecPlace[]> {
    return db().select({ id: TasksSchema.id, statusId: TasksSchema.statusId, kanbanOrder: TasksSchema.kanbanOrder }).from(TasksSchema).where(eq(TasksSchema.goalId, goalId));
}

function expectPlacesOfTheirOwn(places: KanbanSpecPlace[]): void {
    const taken = places.map((place) => `${place.statusId}:${place.kanbanOrder}`);
    expect(places.every((place) => place.kanbanOrder !== null)).toBe(true);
    expect(new Set(taken).size).toBe(places.length);
}

describe('Kanban board: where tasks appear and land (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();
        owner = await account('owner');
        stranger = await account('stranger');
    }, 60_000);

    afterAll(async () => {
        for (const goalId of goalIds) await api.delete('/module/goals', { ...owner.auth, data: { goalId } });
        await db().delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails));
        await db().delete(UsersSchema).where(inArray(UsersSchema.email, emails));
        server?.close();
    }, 60_000);

    describe('a new task', () => {
        it('appears on top of the backlog, above the ones added before it', async () => {
            const { goalId } = await board();

            const [first, second, third] = await addTasks({ goalId, columnId: null, count: 3 });

            expect(await shown({ goalId, columnId: null })).toEqual([third, second, first]);
        });

        it('made for a column appears on top of that column and nowhere else', async () => {
            const { goalId, columns } = await board();
            const [todo, inProgress] = columns;
            const older = await addTasks({ goalId, columnId: inProgress, count: 2 });
            const backlog = await addTasks({ goalId, columnId: null, count: 1 });

            const [added] = await addTasks({ goalId, columnId: inProgress, count: 1 });

            expect(await shown({ goalId, columnId: inProgress })).toEqual([added, older[1], older[0]]);
            expect(await shown({ goalId, columnId: null })).toEqual(backlog);
            expect(await shown({ goalId, columnId: todo })).toEqual([]);
        });

        it('keeps a place of its own when the backlog and the columns are filled in turn', async () => {
            const { goalId, columns } = await board();
            for (let round = 0; round < 4; round++) {
                await addTasks({ goalId, columnId: null, count: 1 });
                for (const columnId of columns) await addTasks({ goalId, columnId, count: 1 });
            }

            const places = await placesOf(goalId);

            expect(places).toHaveLength(16);
            expectPlacesOfTheirOwn(places);
        });
    });

    describe('a task whose column is changed in its card', () => {
        it('goes on top of the new column and leaves the old one', async () => {
            const { goalId, columns } = await board();
            const [todo, done] = [columns[0], columns[2]];
            const waiting = await addTasks({ goalId, columnId: todo, count: 3 });
            const finished = await addTasks({ goalId, columnId: done, count: 2 });

            const answer = await api.patch('/module/tasks', { id: waiting[1], statusId: done }, owner.auth);

            expect(answer.status).toBe(200);
            expect(await shown({ goalId, columnId: done })).toEqual([waiting[1], finished[1], finished[0]]);
            expect(await shown({ goalId, columnId: todo })).toEqual([waiting[2], waiting[0]]);
        });

        it('goes on top of the backlog when it is taken out of its column', async () => {
            const { goalId, columns } = await board();
            const [inColumn] = await addTasks({ goalId, columnId: columns[0], count: 1 });
            const backlog = await addTasks({ goalId, columnId: null, count: 2 });

            const answer = await api.patch('/module/tasks', { id: inColumn, statusId: null }, owner.auth);

            expect(answer.status).toBe(200);
            expect(await shown({ goalId, columnId: null })).toEqual([inColumn, backlog[1], backlog[0]]);
            expect(await shown({ goalId, columnId: columns[0] })).toEqual([]);
        });
    });

    describe('a dragged task', () => {
        it('lands between the two tasks it was dropped between', async () => {
            const { goalId, columns } = await board();
            const [c, b, a] = (await addTasks({ goalId, columnId: columns[1], count: 3 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: columns[0], count: 1 });

            const answer = await drop({ goalId, columnId: columns[1], taskId: moved, after: c, before: b });

            expect(answer.status).toBe(200);
            expect(await shown({ goalId, columnId: columns[1] })).toEqual([c, moved, b, a]);
            expect(await shown({ goalId, columnId: columns[0] })).toEqual([]);
        });

        it('lands at the end when it was dropped under the last task', async () => {
            const { goalId, columns } = await board();
            const [c, b, a] = (await addTasks({ goalId, columnId: columns[1], count: 3 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: null, count: 1 });

            await drop({ goalId, columnId: columns[1], taskId: moved, after: a });

            expect(await shown({ goalId, columnId: columns[1] })).toEqual([c, b, a, moved]);
        });

        it('lands at the top when it was dropped above the first task', async () => {
            const { goalId, columns } = await board();
            const [c, b, a] = (await addTasks({ goalId, columnId: columns[1], count: 3 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: null, count: 1 });

            await drop({ goalId, columnId: columns[1], taskId: moved, before: c });

            expect(await shown({ goalId, columnId: columns[1] })).toEqual([moved, c, b, a]);
        });

        it('lands right above the task it was dropped on when only that task is named, not at the top of the column', async () => {
            const { goalId, columns } = await board();
            const [d, c, b, a] = (await addTasks({ goalId, columnId: columns[1], count: 4 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: null, count: 1 });

            await drop({ goalId, columnId: columns[1], taskId: moved, before: b });

            expect(await shown({ goalId, columnId: columns[1] })).toEqual([d, c, moved, b, a]);
        });

        it('lands right under the task it was dropped under when only that task is named, not at the end of the column', async () => {
            const { goalId, columns } = await board();
            const [d, c, b, a] = (await addTasks({ goalId, columnId: columns[1], count: 4 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: null, count: 1 });

            await drop({ goalId, columnId: columns[1], taskId: moved, after: c });

            expect(await shown({ goalId, columnId: columns[1] })).toEqual([d, c, moved, b, a]);
        });

        it('becomes the only task of an empty column', async () => {
            const { goalId, columns } = await board();
            const [stays, moved] = await addTasks({ goalId, columnId: columns[0], count: 2 });

            const answer = await drop({ goalId, columnId: columns[2], taskId: moved });

            expect(answer.status).toBe(200);
            expect(await shown({ goalId, columnId: columns[2] })).toEqual([moved]);
            expect(await shown({ goalId, columnId: columns[0] })).toEqual([stays]);
        });

        it('goes back to the backlog, to the place it was dropped at', async () => {
            const { goalId, columns } = await board();
            const [b, a] = (await addTasks({ goalId, columnId: null, count: 2 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: columns[0], count: 1 });

            await drop({ goalId, columnId: null, taskId: moved, after: b, before: a });

            expect(await shown({ goalId, columnId: null })).toEqual([b, moved, a]);
            expect(await shown({ goalId, columnId: columns[0] })).toEqual([]);
        });

        it('changes its place inside its own column', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [d, c, b, a] = (await addTasks({ goalId, columnId, count: 4 })).reverse();

            await drop({ goalId, columnId, taskId: a, before: d });
            expect(await shown({ goalId, columnId })).toEqual([a, d, c, b]);

            await drop({ goalId, columnId, taskId: a, after: c, before: b });
            expect(await shown({ goalId, columnId })).toEqual([d, c, a, b]);

            await drop({ goalId, columnId, taskId: d, after: b });
            expect(await shown({ goalId, columnId })).toEqual([c, a, b, d]);
        });

        it('keeps the order of the column however many tasks are dropped into one and the same gap', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [top, bottom] = (await addTasks({ goalId, columnId, count: 2 })).reverse();
            const dropped = await addTasks({ goalId, columnId: null, count: 45 });

            // every next one goes right above the bottom task, so the gap it takes halves every time
            let above = top;
            for (const taskId of dropped) {
                const answer = await drop({ goalId, columnId, taskId, after: above, before: bottom });
                expect(answer.status).toBe(200);
                above = taskId;
            }

            expect(await shown({ goalId, columnId })).toEqual([top, ...dropped, bottom]);
            expectPlacesOfTheirOwn(await placesOf(goalId));
        }, 60_000);

        it('keeps the order of the column however many tasks are dropped at its top one after another', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [first] = await addTasks({ goalId, columnId, count: 1 });
            const dropped = await addTasks({ goalId, columnId: null, count: 30 });

            let topmost = first;
            for (const taskId of dropped) {
                const answer = await drop({ goalId, columnId, taskId, before: topmost });
                expect(answer.status).toBe(200);
                topmost = taskId;
            }

            expect(await shown({ goalId, columnId })).toEqual([...[...dropped].reverse(), first]);
            expectPlacesOfTheirOwn(await placesOf(goalId));
        }, 60_000);

        it('keeps the order of the column however many tasks are dropped at its end one after another', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [first] = await addTasks({ goalId, columnId, count: 1 });
            const dropped = await addTasks({ goalId, columnId: null, count: 30 });

            let last = first;
            for (const taskId of dropped) {
                const answer = await drop({ goalId, columnId, taskId, after: last });
                expect(answer.status).toBe(200);
                last = taskId;
            }

            expect(await shown({ goalId, columnId })).toEqual([first, ...dropped]);
        }, 60_000);

        it('is told where everything in the column is now', async () => {
            const { goalId, columns } = await board();
            const [b, a] = (await addTasks({ goalId, columnId: columns[1], count: 2 })).reverse();
            const [moved] = await addTasks({ goalId, columnId: null, count: 1 });

            const answer = await drop({ goalId, columnId: columns[1], taskId: moved, after: b, before: a });

            const tasks = answer.data.response.tasks as { id: number; kanbanOrder: number }[];
            expect(tasks.map((task) => task.id)).toEqual([b, moved, a]);
            expect(tasks.map((task) => task.kanbanOrder)).toEqual([...tasks.map((task) => task.kanbanOrder)].sort((left, right) => left - right));
        });
    });

    describe('a column read page by page', () => {
        it('shows every task once, in order, across the pages', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[0];
            const added = await addTasks({ goalId, columnId, count: PAGE * 2 + 5 });

            const first = await api.get(`/module/kanban/tasks/${goalId}/${columnId}/null`, owner.auth);

            expect(first.data.response.tasks).toHaveLength(PAGE);
            expect(await shown({ goalId, columnId })).toEqual([...added].reverse());
        }, 60_000);

        it('shows nothing for a column without tasks', async () => {
            const { goalId, columns } = await board();
            await addTasks({ goalId, columnId: null, count: 2 });

            expect(await shown({ goalId, columnId: columns[2] })).toEqual([]);
        });
    });

    describe('a drop that must not happen', () => {
        it('of a task of another project is refused and moves nothing', async () => {
            const mine = await board();
            const other = await board();
            const [foreign] = await addTasks({ goalId: other.goalId, columnId: null, count: 1 });

            const answer = await drop({ goalId: mine.goalId, columnId: mine.columns[0], taskId: foreign });

            expect(answer.status).toBe(404);
            expect(await shown({ goalId: mine.goalId, columnId: mine.columns[0] })).toEqual([]);
            expect(await shown({ goalId: other.goalId, columnId: null })).toEqual([foreign]);
        });

        it('into a column of another project is refused and moves nothing', async () => {
            const mine = await board();
            const other = await board();
            const [task] = await addTasks({ goalId: mine.goalId, columnId: null, count: 1 });

            const answer = await drop({ goalId: mine.goalId, columnId: other.columns[0], taskId: task });

            expect(answer.status).toBe(404);
            expect(await shown({ goalId: mine.goalId, columnId: null })).toEqual([task]);
            expect(await shown({ goalId: other.goalId, columnId: other.columns[0] })).toEqual([]);
        });

        it('next to tasks of another project lands in its column without regard to them', async () => {
            const mine = await board();
            const other = await board();
            const [foreignAbove, foreignBelow] = await addTasks({ goalId: other.goalId, columnId: other.columns[0], count: 2 });
            const [existing] = await addTasks({ goalId: mine.goalId, columnId: mine.columns[0], count: 1 });
            const [task] = await addTasks({ goalId: mine.goalId, columnId: null, count: 1 });

            const answer = await drop({ goalId: mine.goalId, columnId: mine.columns[0], taskId: task, after: foreignAbove, before: foreignBelow });

            expect(answer.status).toBe(200);
            expect((await shown({ goalId: mine.goalId, columnId: mine.columns[0] })).sort()).toEqual([existing, task].sort());
            expectPlacesOfTheirOwn(await placesOf(mine.goalId));
        });

        it('by someone who is not in the project is refused', async () => {
            const { goalId, columns } = await board();
            const [task] = await addTasks({ goalId, columnId: null, count: 1 });

            const answer = await drop({ goalId, columnId: columns[0], taskId: task, auth: stranger.auth });

            expect(answer.status).toBe(403);
            expect(await shown({ goalId, columnId: null })).toEqual([task]);
        });

        it('without a session is refused', async () => {
            const { goalId, columns } = await board();
            const [task] = await addTasks({ goalId, columnId: null, count: 1 });

            const answer = await api.patch('/module/kanban/update-tasks-order-and-column', { goalId, columnId: columns[0], taskId: task, prevTaskId: null, nextTaskId: null });

            expect(answer.status).toBe(401);
        });
    });

    describe('a column that is deleted', () => {
        it('leaves its tasks in the backlog, each at a place of its own, in the order they had', async () => {
            const { goalId, columns } = await board();
            const backlog = await addTasks({ goalId, columnId: null, count: 3 });
            const inColumn = await addTasks({ goalId, columnId: columns[1], count: 3 });

            const answer = await api.post('/module/kanban/delete-status', { id: columns[1] }, owner.auth);

            expect(answer.status).toBe(200);
            expect(answer.data.response).toBe(true);
            const statuses = (await api.post('/module/kanban/fetch-statuses', { goalId }, owner.auth)).data.response as { id: number }[];
            expect(statuses.map((status) => status.id)).toEqual([columns[0], columns[2]]);
            const left = await shown({ goalId, columnId: null });
            expect([...left].sort()).toEqual([...backlog, ...inColumn].sort());
            expect(left.filter((id) => inColumn.includes(id))).toEqual([...inColumn].reverse());
            expect(left.filter((id) => backlog.includes(id))).toEqual([...backlog].reverse());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('is deleted as well when its tasks hold the same places as tasks of the backlog', async () => {
            const { goalId, columns } = await board();
            const backlog = await addTasks({ goalId, columnId: null, count: 2 });
            const inColumn = await addTasks({ goalId, columnId: columns[1], count: 2 });
            const places = await placesOf(goalId);
            for (const [index, taskId] of inColumn.entries()) {
                const same = places.find((place) => place.id === backlog[index])!.kanbanOrder;
                await db().update(TasksSchema).set({ kanbanOrder: same }).where(eq(TasksSchema.id, taskId));
            }

            const answer = await api.post('/module/kanban/delete-status', { id: columns[1] }, owner.auth);

            expect(answer.data.response).toBe(true);
            expect((await shown({ goalId, columnId: null })).sort()).toEqual([...backlog, ...inColumn].sort());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });
    });

    describe('at the same moment', () => {
        it('tasks made for one column all appear in it, each at a place of its own', async () => {
            const { goalId, columns } = await board();

            const answers = await Promise.all(
                Array.from({ length: AT_ONCE }, (_, index) => api.post('/module/tasks', { goalId, statusId: columns[0], description: `at once ${index + 1}` }, owner.auth))
            );

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
            expect((await shown({ goalId, columnId: columns[0] })).sort()).toEqual(answers.map((answer) => answer.data.response.id as number).sort());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('tasks dropped into an empty column all land in it, each at a place of its own', async () => {
            const { goalId, columns } = await board();
            const tasks = await addTasks({ goalId, columnId: null, count: AT_ONCE });

            const answers = await Promise.all(tasks.map((taskId) => drop({ goalId, columnId: columns[2], taskId })));

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
            expect((await shown({ goalId, columnId: columns[2] })).sort()).toEqual([...tasks].sort());
            expect(await shown({ goalId, columnId: null })).toEqual([]);
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('tasks dropped between the same two tasks all land between them, each at a place of its own', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [top, bottom] = (await addTasks({ goalId, columnId, count: 2 })).reverse();
            const tasks = await addTasks({ goalId, columnId: null, count: AT_ONCE });

            const answers = await Promise.all(tasks.map((taskId) => drop({ goalId, columnId, taskId, after: top, before: bottom })));

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
            const column = await shown({ goalId, columnId });
            expect(column[0]).toBe(top);
            expect(column.at(-1)).toBe(bottom);
            expect(column.slice(1, -1).sort()).toEqual([...tasks].sort());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('tasks dropped at the top of one column all land above its first task, each at a place of its own', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [second, first] = await addTasks({ goalId, columnId, count: 2 });
            const tasks = await addTasks({ goalId, columnId: null, count: AT_ONCE });

            const answers = await Promise.all(tasks.map((taskId) => drop({ goalId, columnId, taskId, before: first })));

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
            const column = await shown({ goalId, columnId });
            expect(column.slice(-2)).toEqual([first, second]);
            expect(column.slice(0, -2).sort()).toEqual([...tasks].sort());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('tasks dropped at the end of one column all land under its last task, each at a place of its own', async () => {
            const { goalId, columns } = await board();
            const columnId = columns[1];
            const [last, first] = await addTasks({ goalId, columnId, count: 2 });
            const tasks = await addTasks({ goalId, columnId: null, count: AT_ONCE });

            const answers = await Promise.all(tasks.map((taskId) => drop({ goalId, columnId, taskId, after: last })));

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
            const column = await shown({ goalId, columnId });
            expect(column.slice(0, 2)).toEqual([first, last]);
            expect(column.slice(2).sort()).toEqual([...tasks].sort());
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('new tasks, tasks moved in their card and dragged tasks of one project all get where they were sent', async () => {
            const { goalId, columns } = await board();
            const [todo, inProgress, done] = columns;
            const movedInCard = await addTasks({ goalId, columnId: null, count: 6 });
            const dragged = await addTasks({ goalId, columnId: todo, count: 6 });

            const answers = await Promise.all([
                ...Array.from({ length: 6 }, (_, index) => api.post('/module/tasks', { goalId, description: `new in backlog ${index}` }, owner.auth)),
                ...Array.from({ length: 6 }, (_, index) => api.post('/module/tasks', { goalId, statusId: inProgress, description: `new in column ${index}` }, owner.auth)),
                ...movedInCard.map((id) => api.patch('/module/tasks', { id, statusId: inProgress }, owner.auth)),
                ...dragged.map((taskId) => drop({ goalId, columnId: done, taskId })),
            ]);

            expect(answers.map((answer) => answer.status)).toEqual(Array(24).fill(200));
            const newInBacklog = answers.slice(0, 6).map((answer) => answer.data.response.id as number);
            const newInColumn = answers.slice(6, 12).map((answer) => answer.data.response.id as number);
            expect((await shown({ goalId, columnId: null })).sort()).toEqual(newInBacklog.sort());
            expect((await shown({ goalId, columnId: inProgress })).sort()).toEqual([...newInColumn, ...movedInCard].sort());
            expect((await shown({ goalId, columnId: done })).sort()).toEqual([...dragged].sort());
            expect(await shown({ goalId, columnId: todo })).toEqual([]);
            expectPlacesOfTheirOwn(await placesOf(goalId));
        });

        it('one task dragged to two columns ends up in one of them, once', async () => {
            const { goalId, columns } = await board();
            const [task] = await addTasks({ goalId, columnId: null, count: 1 });

            const answers = await Promise.all([drop({ goalId, columnId: columns[0], taskId: task }), drop({ goalId, columnId: columns[2], taskId: task })]);

            expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
            const found = [await shown({ goalId, columnId: null }), await shown({ goalId, columnId: columns[0] }), await shown({ goalId, columnId: columns[2] })];
            expect(found[0]).toEqual([]);
            expect([...found[1], ...found[2]]).toEqual([task]);
        });

        it('boards of two projects do not get in each other\'s way', async () => {
            const [left, right] = [await board(), await board()];

            const answers = await Promise.all(
                [left, right].flatMap(({ goalId, columns }) =>
                    Array.from({ length: AT_ONCE }, (_, index) => api.post('/module/tasks', { goalId, statusId: columns[0], description: `side by side ${index}` }, owner.auth))
                )
            );

            expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE * 2).fill(200));
            expect(await shown({ goalId: left.goalId, columnId: left.columns[0] })).toHaveLength(AT_ONCE);
            expect(await shown({ goalId: right.goalId, columnId: right.columns[0] })).toHaveLength(AT_ONCE);
        });
    });
});
