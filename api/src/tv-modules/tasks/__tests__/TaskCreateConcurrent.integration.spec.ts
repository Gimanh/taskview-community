import axios from 'axios';
import { eq } from 'drizzle-orm';
import type http from 'http';
import { CollaborationUsersSchema, TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import AuthModel from '../../auth/AuthModel';
import type { TaskCreateConcurrentSpecAuth } from './TaskCreateConcurrent.integration.spec.types';

// Tasks created in one project at the same moment: every new task takes the place at the top of its column,
// and that place is unique. Needs the vitest PostgreSQL.

const port = 1871;
const PASSWORD = 'user1!#Q';
const AT_ONCE = 12;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;

let server: http.Server;
let owner: TaskCreateConcurrentSpecAuth;
let ownerEmail = '';
let goalId = 0;
let statusId = 0;

describe('POST /module/tasks: several tasks created at once in one project (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        server = new App(port).listen();

        ownerEmail = `${Date.now()}create-at-once@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email: ownerEmail, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(ownerEmail, true);
        if (!user) throw new Error('registered user not found');
        await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
        const login = await api.post('/module/auth/login', { login: ownerEmail, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = { headers: { Authorization: `Bearer ${login.data.access}` } };

        goalId = (await api.post('/module/goals', { name: `create-at-once-${Date.now()}` }, owner)).data.response.id;
        statusId = (await api.post('/module/kanban/add-status', { goalId, name: 'create at once column' }, owner)).data.response.id;
    }, 60_000);

    afterAll(async () => {
        if (goalId) await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(CollaborationUsersSchema).where(eq(CollaborationUsersSchema.email, ownerEmail));
        await db().delete(UsersSchema).where(eq(UsersSchema.email, ownerEmail));
        server?.close();
    }, 60_000);

    it('creates every one of them in the backlog, each at a place of its own', async () => {
        const answers = await Promise.all(
            Array.from({ length: AT_ONCE }, (_, index) => api.post('/module/tasks', { goalId, description: `at once ${index + 1}` }, owner))
        );

        expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
        const places = await db().select({ place: TasksSchema.kanbanOrder }).from(TasksSchema).where(eq(TasksSchema.goalId, goalId));
        expect(new Set(places.map((row) => row.place)).size).toBe(AT_ONCE);
    });

    it('creates every one of them in a kanban column, each at a place of its own', async () => {
        const answers = await Promise.all(
            Array.from({ length: AT_ONCE }, (_, index) => api.post('/module/tasks', { goalId, statusId, description: `in column ${index + 1}` }, owner))
        );

        expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
        const places = await db().select({ place: TasksSchema.kanbanOrder }).from(TasksSchema).where(eq(TasksSchema.statusId, statusId));
        expect(new Set(places.map((row) => row.place)).size).toBe(AT_ONCE);
    });

    it('moves tasks into a kanban column at once, each to a place of its own', async () => {
        const created = await Promise.all(
            Array.from({ length: AT_ONCE }, (_, index) => api.post('/module/tasks', { goalId, description: `to move ${index + 1}` }, owner))
        );
        const taskIds: number[] = created.map((answer) => answer.data.response.id);
        const column = (await api.post('/module/kanban/add-status', { goalId, name: 'moved at once' }, owner)).data.response.id;

        const answers = await Promise.all(taskIds.map((id) => api.patch('/module/tasks', { id, statusId: column }, owner)));

        expect(answers.map((answer) => answer.status)).toEqual(Array(AT_ONCE).fill(200));
        const places = await db().select({ place: TasksSchema.kanbanOrder }).from(TasksSchema).where(eq(TasksSchema.statusId, column));
        expect(new Set(places.map((row) => row.place)).size).toBe(AT_ONCE);
    });
});
