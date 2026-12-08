import axios from 'axios';
import type http from 'http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';

const port = 1847;
const LOGIN = 'test@mail.dest';
const PASSWORD = 'user1!#Q';

let server: http.Server;
let jwt = '';
let goalId = 0;
let listA = 0;
let listB = 0;
let inA = 0;
let inB = 0;
let outside = 0;

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const asUser = () => ({ headers: { Authorization: `Bearer ${jwt}` } });

async function createList(name: string): Promise<number> {
    const response = await api.post('/module/goal_lists', { goalId, name }, asUser());
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function createTask(description: string, goalListId?: number): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description, ...(goalListId ? { goalListId } : {}) }, asUser());
    expect(response.status).toBe(200);
    return response.data.response.id;
}

async function fetchIds(lists?: unknown): Promise<number[]> {
    const response = await api.get('/module/tasks', {
        ...asUser(),
        params: {
            goalId,
            componentId: -1401,
            page: 0,
            showCompleted: 0,
            firstNew: 1,
            ...(lists === undefined ? {} : { filters: JSON.stringify({ lists }) }),
        },
    });
    expect(response.status).toBe(200);
    return response.data.response.map((task: { id: number }) => task.id).sort((a: number, b: number) => a - b);
}

describe('Task fetch filter by lists', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));

    beforeAll(async () => {
        server = new App(port).listen();
        const login = await api.post('/module/auth/login', { login: LOGIN, password: PASSWORD });
        expect(login.status).toBe(200);
        jwt = login.data.access;

        const goal = await api.post('/module/goals', { name: `list-filter-${Date.now()}` }, asUser());
        goalId = goal.data.response.id;
        listA = await createList('A');
        listB = await createList('B');
        inA = await createTask('in A', listA);
        inB = await createTask('in B', listB);
        outside = await createTask('outside');
    });

    afterAll(async () => {
        if (goalId) await api.delete('/module/goals', { ...asUser(), data: { goalId } });
        server?.close();
    });

    it('returns every task without the filter or with an empty one', async () => {
        expect(await fetchIds()).toEqual([inA, inB, outside]);
        expect(await fetchIds([])).toEqual([inA, inB, outside]);
    });

    it('returns the tasks of the chosen lists', async () => {
        expect(await fetchIds([listA])).toEqual([inA]);
        expect(await fetchIds([listA, listB])).toEqual([inA, inB]);
    });

    it('treats 0 as tasks outside every list', async () => {
        expect(await fetchIds([0])).toEqual([outside]);
        expect(await fetchIds([0, listB])).toEqual([inB, outside]);
    });

    it('finds nothing for a list of another project and refuses a value that is not a list of ids', async () => {
        expect(await fetchIds([2147483000])).toEqual([]);
        const bad = await api.get('/module/tasks', {
            ...asUser(),
            params: { goalId, componentId: -1401, page: 0, showCompleted: 0, firstNew: 1, filters: JSON.stringify({ lists: ['x'] }) },
        });
        expect(bad.status).toBe(400);
    });
});
