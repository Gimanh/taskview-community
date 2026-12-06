import http from 'http';
import { createHmac } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { decrypt } from '../../../utils/crypto';
import { cleanupGoal, createApi, insertIntegration, integrationsOfGoal, loginAndCreateGoal, mappingsOf, tasksOfGoal } from './support';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

vi.mock('../providers/github-app.provider', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../providers/github-app.provider')>()),
    exchangeGitHubAppCode: vi.fn().mockResolvedValue('ghu-user-token'),
}));

const port = 1819;
const url = `http://localhost:${port}`;
const api = createApi(port);
const NONCE_COOKIE = 'tv_integrations_oauth';
const APP_SECRET = 'app-webhook-secret-under-test';
const OAUTH_SECRET = 'oauth-webhook-secret-under-test';
const stamp = Date.now();
const INSTALLATION = `7${stamp}`;
const OTHER_INSTALLATION = `8${stamp}`;

const APP_ENV: Record<string, string> = {
    GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
    GITHUB_APP_CLIENT_SECRET: 'app-secret',
    GITHUB_APP_SLUG: 'taskview-test',
    GITHUB_APP_PRIVATE_KEY: 'not-used-by-this-spec',
    GITHUB_APP_WEBHOOK_SECRET: APP_SECRET,
    GITHUB_APP_CALLBACK_URL: `${url}/module/integrations/oauth/github/callback`,
};

let server: http.Server;
let jwt = '';
let goalId = 0;

const auth = () => ({ headers: { Authorization: `Bearer ${jwt}` } });

const initiate = (authType?: string, provider = 'github') =>
    api.get(`/module/integrations/oauth/${provider}?projectId=${goalId}&token=${encodeURIComponent(jwt)}${authType ? `&authType=${authType}` : ''}`);

const nonceFrom = (response: { headers: Record<string, unknown> }): string => {
    const raw = ([] as string[]).concat((response.headers['set-cookie'] as string[]) ?? []);
    return (raw.find((entry) => entry.startsWith(`${NONCE_COOKIE}=`)) as string).split(';')[0].split('=')[1];
};

const post = (path: string, body: unknown, headers: Record<string, string>) =>
    api.post(path, JSON.stringify(body), { headers: { 'Content-Type': 'application/json', ...headers } });

const signed = (body: unknown, event: string, secret = APP_SECRET) => ({
    'X-GitHub-Event': event,
    'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex'),
});

const appWebhook = (body: unknown, event = 'issues', secret = APP_SECRET) =>
    post('/module/integrations/webhook/github-app', body, signed(body, event, secret));

const rowOf = async (id: number) => (await integrationsOfGoal(goalId)).find((row) => row.id === id);

/**
 * A GitHub App integration never trusts an installation id from a redirect and
 * holds no long-lived token. Inbound events arrive on one endpoint signed with
 * the app's secret and are routed by installation and repository id.
 */
describe('GitHub App integration', () => {
    beforeAll(async () => {
        Object.assign(process.env, APP_ENV);
        process.env.GITHUB_INTEGRATION_CLIENT_ID ??= 'test-client';
        process.env.GITHUB_INTEGRATION_CALLBACK_URL ??= `${url}/module/integrations/oauth/github/callback`;
        process.env.ENCRYPTION_KEY ??= 'ab'.repeat(32);
        server = new App(port).listen();
        ({ jwt, goalId } = await loginAndCreateGoal(api, `integrations-github-app-it-${stamp}`));
    });

    afterAll(async () => {
        await cleanupGoal(api, jwt, goalId);
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    describe('configuration', () => {
        it('requires a session', async () => {
            const response = await api.get('/module/integrations/config');
            expect(response.status).toBe(401);
        });

        it('reports the app as available with its install link', async () => {
            const response = await api.get('/module/integrations/config', auth());
            expect(response.status).toBe(200);
            expect(response.data.response).toEqual({
                githubApp: { enabled: true, installUrl: 'https://github.com/apps/taskview-test/installations/new' },
            });
        });

        it('reports the app as unavailable and refuses the flow while a variable is missing', async () => {
            delete process.env.GITHUB_APP_SLUG;
            try {
                const config = await api.get('/module/integrations/config', auth());
                expect(config.data.response).toEqual({ githubApp: { enabled: false, installUrl: null } });

                const started = await initiate('github_app');
                expect(started.status).toBe(400);
                expect(started.headers['set-cookie']).toBeUndefined();
            } finally {
                process.env.GITHUB_APP_SLUG = APP_ENV.GITHUB_APP_SLUG;
            }
        });
    });

    describe('connecting', () => {
        it('refuses an unknown auth type', async () => {
            expect((await initiate('personal_token')).status).toBe(400);
        });

        it('refuses the app flow for another provider', async () => {
            expect((await initiate('github_app', 'gitlab')).status).toBe(400);
        });

        it('sends the user to the app, not to the OAuth client', async () => {
            const response = await initiate('github_app');
            expect(response.status).toBe(302);
            const location = new URL(response.headers.location as string);
            expect(location.searchParams.get('client_id')).toBe('Iv23-app-client');
            expect(location.searchParams.has('scope')).toBe(false);
        });

        it('stores a pending app integration holding only the short-lived user token', async () => {
            const started = await initiate('github_app');
            const state = new URL(started.headers.location as string).searchParams.get('state') as string;
            const response = await api.get(
                `/module/integrations/oauth/github/callback?code=whatever&installation_id=${OTHER_INSTALLATION}&state=${encodeURIComponent(state)}`,
                { headers: { Cookie: `${NONCE_COOKIE}=${nonceFrom(started)}` } },
            );
            expect(response.headers.location).toContain('oauth=success');

            const rows = (await integrationsOfGoal(goalId)).filter((row) => row.auth_type === 'github_app' && !row.repo_full_name);
            expect(rows).toHaveLength(1);
            expect(rows[0].installation_id).toBeNull();
            expect(decrypt(rows[0].access_token_encrypted as string)).toBe('ghu-user-token');

            const listed = await api.get(`/module/integrations?projectId=${goalId}`, auth());
            const item = (listed.data.response as { id: number; authType: string }[]).find((i) => i.id === rows[0].id);
            expect(item?.authType).toBe('github_app');
            expect(JSON.stringify(item)).not.toContain('installation');
        });
    });

    describe('inbound webhook', () => {
        const repoId = `5${stamp}`;
        const otherRepoId = `6${stamp}`;
        const repoName = `app-it/repo-${stamp}`;
        let appIntegrationId = 0;
        let otherRepoIntegrationId = 0;
        let oauthIntegrationId = 0;

        const issueEvent = (number: number, overrides: Record<string, unknown> = {}) => ({
            action: 'opened',
            installation: { id: Number(INSTALLATION) },
            repository: { id: Number(repoId), full_name: repoName },
            issue: { number, title: `Issue ${number}`, body: `Body ${number}` },
            ...overrides,
        });

        beforeAll(async () => {
            appIntegrationId = await insertIntegration({
                provider: 'github', projectId: goalId, repoFullName: repoName, repoExternalId: repoId,
                authType: 'github_app', installationId: INSTALLATION,
            });
            otherRepoIntegrationId = await insertIntegration({
                provider: 'github', projectId: goalId, repoFullName: `app-it/other-${stamp}`, repoExternalId: otherRepoId,
                authType: 'github_app', installationId: INSTALLATION,
            });
            oauthIntegrationId = await insertIntegration({
                provider: 'github', projectId: goalId, repoFullName: `app-it/oauth-${stamp}`, webhookSecret: OAUTH_SECRET,
            });
        });

        it('refuses a delivery without a signature', async () => {
            const response = await post('/module/integrations/webhook/github-app', issueEvent(1), { 'X-GitHub-Event': 'issues' });
            expect(response.status).toBe(401);
        });

        it('refuses a delivery signed with another secret before looking at it', async () => {
            const response = await appWebhook(issueEvent(1), 'issues', 'guessed-secret');
            expect(response.status).toBe(401);
            expect(await mappingsOf(appIntegrationId)).toHaveLength(0);
        });

        it('refuses a delivery signed with a per-repository OAuth webhook secret', async () => {
            const response = await appWebhook(issueEvent(1), 'issues', OAUTH_SECRET);
            expect(response.status).toBe(401);
        });

        it('creates a task for an issue opened in the connected repository', async () => {
            const response = await appWebhook(issueEvent(1));
            expect(response.status).toBe(200);

            const mappings = await mappingsOf(appIntegrationId);
            expect(mappings.map((m) => m.issue_number)).toEqual([1]);
            const task = (await tasksOfGoal(goalId)).find((t) => t.id === mappings[0].task_id);
            expect(task).toMatchObject({ description: 'Issue 1', note: 'Body 1', complete: false });
            expect(task?.source_url).toContain(`${repoName}/issues/1`);
            expect(await mappingsOf(otherRepoIntegrationId)).toHaveLength(0);
        });

        it('does not create the task twice for a redelivered event', async () => {
            expect((await appWebhook(issueEvent(1))).status).toBe(200);
            expect(await mappingsOf(appIntegrationId)).toHaveLength(1);
        });

        it('closes and reopens the task with the issue', async () => {
            await appWebhook(issueEvent(1, { action: 'closed' }));
            let mapping = (await mappingsOf(appIntegrationId))[0];
            expect(mapping.issue_state).toBe('closed');
            expect((await tasksOfGoal(goalId)).find((t) => t.id === mapping.task_id)?.complete).toBe(true);

            await appWebhook(issueEvent(1, { action: 'reopened' }));
            mapping = (await mappingsOf(appIntegrationId))[0];
            expect(mapping.issue_state).toBe('open');
            expect((await tasksOfGoal(goalId)).find((t) => t.id === mapping.task_id)?.complete).toBe(false);
        });

        it('ignores the same repository id arriving from another installation', async () => {
            const response = await appWebhook(issueEvent(2, { installation: { id: Number(OTHER_INSTALLATION) } }));
            expect(response.status).toBe(200);
            expect((await mappingsOf(appIntegrationId)).map((m) => m.issue_number)).toEqual([1]);
        });

        it('acknowledges an issue from a repository nobody connected', async () => {
            const response = await appWebhook(issueEvent(3, { repository: { id: 999, full_name: 'app-it/unconnected' } }));
            expect(response.status).toBe(200);
            expect((await mappingsOf(appIntegrationId)).map((m) => m.issue_number)).toEqual([1]);
        });

        it('never feeds an app integration from the per-repository OAuth webhook', async () => {
            const body = { action: 'opened', repository: { full_name: repoName }, issue: { number: 4, title: 'Forged', body: null } };
            const response = await post('/module/integrations/webhook/github', body, signed(body, 'issues', APP_SECRET));
            expect(response.status).toBe(404);
            expect((await mappingsOf(appIntegrationId)).map((m) => m.issue_number)).toEqual([1]);
        });

        it('switches off only the repository removed from the installation', async () => {
            const body = {
                action: 'removed',
                installation: { id: Number(INSTALLATION) },
                repositories_removed: [{ id: Number(otherRepoId), full_name: `app-it/other-${stamp}` }],
            };
            expect((await appWebhook(body, 'installation_repositories')).status).toBe(200);

            expect((await rowOf(otherRepoIntegrationId))?.is_active).toBe(false);
            expect((await rowOf(appIntegrationId))?.is_active).toBe(true);
        });

        it('leaves everything alone when an installation is merely created', async () => {
            const body = { action: 'created', installation: { id: Number(INSTALLATION) } };
            expect((await appWebhook(body, 'installation')).status).toBe(200);
            expect((await rowOf(appIntegrationId))?.is_active).toBe(true);
        });

        it('switches off the integrations of a deleted installation and nothing else', async () => {
            const body = { action: 'deleted', installation: { id: Number(INSTALLATION) } };
            expect((await appWebhook(body, 'installation')).status).toBe(200);

            expect((await rowOf(appIntegrationId))?.is_active).toBe(false);
            expect((await rowOf(oauthIntegrationId))?.is_active).toBe(true);
        });

        it('stops creating tasks once the integration is switched off', async () => {
            expect((await appWebhook(issueEvent(5))).status).toBe(200);
            expect((await mappingsOf(appIntegrationId)).map((m) => m.issue_number)).toEqual([1]);
        });
    });
});
