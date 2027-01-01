import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { getJobQueue } from '../../../core/JobQueue';
import { Database } from '../../../modules/db';
import { INTEGRATIONS_COMMENT_OUTBOUND_QUEUE, INTEGRATIONS_COMMENT_SYNC_QUEUE } from '../types';
import {
    CommentSpecFixtures,
    PROVIDER_API,
    captureBroadcasts,
    commentRow,
    insertIntegration,
    integrationColumns,
    issueCommentsPath,
    linkIssue,
    nockListing,
    setColumns,
} from './support';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

// Runs alone (vitest.serial-specs.ts): the real job queue picks up the jobs, so no other spec process may share it
const port = 1869;
const api: AxiosInstance = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true, httpAgent: new http.Agent({ keepAlive: false }), timeout: 10000 });
const stamp = Date.now();
const unmatched: string[] = [];

const fx = new CommentSpecFixtures({ api, label: 'cqueue' });
let server: http.Server;
let goalId = 0;
let seq = 0;

async function linked(issues = 1) {
    const repo = `cqueue/repo-${stamp}-${++seq}`;
    const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: repo, accessToken: 'tok' });
    await setColumns({ table: 'tasks.integrations', id: integrationId, values: { comment_events: 'subscribed', comments_outbound_enabled: true } });
    const taskIds: number[] = [];
    for (let i = 1; i <= issues; i++) taskIds.push(await linkIssue({ integrationId, goalId, issueNumber: i }));
    return { integrationId, repo, taskIds };
}

describe('Comment queues on the real job queue', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        nock.disableNetConnect();
        nock.enableNetConnect(/localhost|127\.0\.0\.1/);
        nock.emitter.on('no match', (req: { hostname?: string; path?: string }) => {
            if (req.hostname && !/localhost|127\.0\.0\.1/.test(req.hostname)) unmatched.push(`${req.hostname}${req.path ?? ''}`);
        });
        captureBroadcasts();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('cqueue');
        const queue = await vi.waitFor(() => getJobQueue(), { timeout: 20000 });
        for (const name of [INTEGRATIONS_COMMENT_OUTBOUND_QUEUE, INTEGRATIONS_COMMENT_SYNC_QUEUE]) await queue.deleteAllJobs(name);
    }, 60000);

    afterEach(() => {
        expect(nock.pendingMocks()).toEqual([]);
        expect(unmatched).toEqual([]);
        nock.cleanAll();
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    it('T-311 creates both queues on start and schedules neither', async () => {
        await vi.waitFor(async () => {
            const queues = await Database.getInstance().query<{ name: string }>(
                'SELECT name FROM pgboss.queue WHERE name = ANY($1)', [['integrations-comment-outbound', 'integrations-comment-sync']],
            );
            expect(queues.rows.map((row) => row.name).sort()).toEqual(['integrations-comment-outbound', 'integrations-comment-sync']);
        }, { timeout: 10000 });
        const schedules = await Database.getInstance().query('SELECT name FROM pgboss.schedule WHERE name = ANY($1)', [['integrations-comment-outbound', 'integrations-comment-sync']]);
        expect(schedules.rows).toEqual([]);
    });

    it('T-310 posts a comment through the worker', async () => {
        const l = await linked();
        nock(PROVIDER_API.github).post(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).reply(201, { id: 555 });
        const response = await api.post(`/module/comments/task/${l.taskIds[0]}`, { body: '<p>through the queue</p>', postExternal: true }, fx.owner);
        expect(response.status).toBe(200);
        const id = response.data.response.id as number;
        await vi.waitFor(async () => expect((await commentRow(id)).outbound_status).toBe('posted'), { timeout: 10000, interval: 250 });
    }, 15000);

    it('T-312 sends one update with the latest text for two quick edits', async () => {
        const l = await linked();
        nock(PROVIDER_API.github).post(issueCommentsPath({ provider: 'github', repo: l.repo, issueNumber: 1 })).reply(201, { id: 556 });
        const id = (await api.post(`/module/comments/task/${l.taskIds[0]}`, { body: '<p>v1</p>', postExternal: true }, fx.owner)).data.response.id as number;
        await vi.waitFor(async () => expect((await commentRow(id)).outbound_status).toBe('posted'), { timeout: 10000, interval: 250 });

        const patches: string[] = [];
        nock(PROVIDER_API.github).patch(`/repos/${l.repo}/issues/comments/556`).reply(200, (_uri, body) => {
            patches.push((body as { body: string }).body);
            return { id: 556 };
        });
        // one right after the other: sent at once, either could be stored last
        await api.patch(`/module/comments/${id}`, { body: '<p>v2</p>' }, fx.owner);
        await api.patch(`/module/comments/${id}`, { body: '<p>v3 latest</p>' }, fx.owner);
        await vi.waitFor(async () => expect((await commentRow(id)).outbound_posted_version).toBe(2), { timeout: 10000, interval: 250 });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(patches).toHaveLength(1);
        expect(patches[0]).toContain('v3 latest');
    }, 20000);

    it('T-313 runs the comment job of a manual Sync to the end', async () => {
        const l = await linked(2);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}/issues`).query(true).reply(200, []);
        nock(PROVIDER_API.github).get(`/repos/${l.repo}`).optionally().reply(200, { private: false });
        nockListing({ provider: 'github', repo: l.repo, issueNumber: 1, pages: [[]] });
        nockListing({ provider: 'github', repo: l.repo, issueNumber: 2, pages: [[]] });
        const response = await api.post('/module/integrations/sync', { integrationId: l.integrationId }, fx.owner);
        expect(response.data.response.comments).toBe('started');
        await vi.waitFor(async () => expect((await integrationColumns(l.integrationId)).comments_sync_state).toBe('done'), { timeout: 10000, interval: 250 });
    }, 15000);
});
