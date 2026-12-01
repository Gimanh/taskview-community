import axios from 'axios';
import fs from 'fs/promises';
import type http from 'http';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';

const port = 1846;
const MIGRATION = join(__dirname, '../../../migrations/taskview/sql/1.79.0/0.alter-goals-deadline.sql');
const LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';

let server: http.Server;
let jwt = '';
const goalIds: number[] = [];

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const asUser = () => ({ headers: { Authorization: `Bearer ${jwt}` } });

async function createGoal(extra: Record<string, unknown> = {}) {
    const response = await api.post('/module/goals', { name: `deadline-${Date.now()}-${goalIds.length}`, ...extra }, asUser());
    const id = response.data?.response?.id;
    if (id) goalIds.push(id);
    return response;
}

const update = (body: Record<string, unknown>) => api.patch('/module/goals', body, asUser());

describe('Project deadline', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));

    beforeAll(async () => {
        const client = await Database.getInstance().getClient();
        try {
            await client.query(await fs.readFile(MIGRATION, 'utf-8'));
        } finally {
            client.release();
        }
        server = new App(port).listen();
        const login = await api.post('/module/auth/login', { login: LOGIN, password: PASSWORD });
        expect(login.status).toBe(200);
        jwt = login.data.access;
    });

    afterAll(async () => {
        for (const goalId of goalIds) await api.delete('/module/goals', { ...asUser(), data: { goalId } });
        server?.close();
    });

    it('is empty for a new project and can be given on creation', async () => {
        expect((await createGoal()).data.response.deadline).toBeNull();
        expect((await createGoal({ deadline: '2027-03-15' })).data.response.deadline).toBe('2027-03-15');
    });

    it('is set, kept by other edits, listed and removed', async () => {
        const id: number = (await createGoal()).data.response.id;

        const set = await update({ id, deadline: '2027-01-31' });
        expect(set.status).toBe(200);
        expect(set.data.response.deadline).toBe('2027-01-31');

        expect((await update({ id, name: `renamed-${Date.now()}` })).data.response.deadline).toBe('2027-01-31');

        const listed = await api.get('/module/goals', asUser());
        expect(listed.data.response.find((goal: { id: number }) => goal.id === id).deadline).toBe('2027-01-31');

        expect((await update({ id, deadline: null })).data.response.deadline).toBeNull();
    });

    it('refuses a value that is not a real calendar day', async () => {
        const id: number = (await createGoal()).data.response.id;
        for (const deadline of ['2027-02-30', '31.01.2027', '2027-01-31T10:00:00Z', '', 20270131]) {
            expect((await update({ id, deadline })).status).toBe(400);
        }
        expect((await createGoal({ deadline: 'tomorrow' })).status).toBe(400);
    });

    it('does not let the Inbox have a deadline', async () => {
        const listed = await api.get('/module/goals', asUser());
        const inbox = listed.data.response.find((goal: { isInbox: boolean }) => goal.isInbox);
        expect(inbox).toBeDefined();

        expect((await update({ id: inbox.id, deadline: '2027-01-31' })).data.response).toBe(false);
        const after = await api.get('/module/goals', asUser());
        expect(after.data.response.find((goal: { id: number }) => goal.id === inbox.id).deadline).toBeNull();
    });
});
