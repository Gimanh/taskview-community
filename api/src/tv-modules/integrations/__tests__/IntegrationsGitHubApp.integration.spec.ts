import http from 'http';
import { createHmac } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nock from 'nock';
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

const initiateSwitch = (integrationId: number | string, authType = 'github_app') =>
    api.get(`/module/integrations/oauth/github?projectId=${goalId}&token=${encodeURIComponent(jwt)}&authType=${authType}&integrationId=${integrationId}`);

const finishSwitch = async (started: { headers: Record<string, unknown> }) => {
    const state = new URL(started.headers.location as string).searchParams.get('state') as string;
    return api.get(`/module/integrations/oauth/github/callback?code=whatever&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: `${NONCE_COOKIE}=${nonceFrom(started)}` },
    });
};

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
    describe('switching an OAuth integration to the app', () => {
        const SWITCH_INSTALLATION = `9${stamp}`;
        const repoId = `4${stamp}`;
        const repoName = `app-it/switch-${stamp}`;
        const oauthHookSecret = 'switch-oauth-hook-secret';
        let oauthId = 0;
        let uninstalledId = 0;
        let taskId = 0;

        const userCanReach = (repos: { id: number; full_name: string }[]) => {
            nock('https://api.github.com').get('/user/installations').query(true)
                .matchHeader('authorization', 'Bearer ghu-user-token')
                .reply(200, { installations: [{ id: Number(SWITCH_INSTALLATION) }] });
            nock('https://api.github.com').get(`/user/installations/${SWITCH_INSTALLATION}/repositories`).query(true)
                .reply(200, {
                    repositories: repos.map((repo) => ({
                        ...repo, name: 'r', private: true, description: null, html_url: '', permissions: { push: true, pull: true },
                    })),
                });
        };

        beforeAll(async () => {
            nock.disableNetConnect();
            nock.enableNetConnect(/localhost|127\.0\.0\.1/);

            oauthId = await insertIntegration({
                provider: 'github', projectId: goalId, repoFullName: repoName, repoExternalId: repoId,
                accessToken: 'gho-old-token', webhookSecret: oauthHookSecret,
            });
            uninstalledId = await insertIntegration({
                provider: 'github', projectId: goalId, repoFullName: `app-it/not-installed-${stamp}`, repoExternalId: `3${stamp}`,
                accessToken: 'gho-old-token',
            });

            const body = { action: 'opened', repository: { full_name: repoName }, issue: { number: 1, title: 'Before the switch', body: null } };
            const response = await post('/module/integrations/webhook/github', body, signed(body, 'issues', oauthHookSecret));
            expect(response.status).toBe(200);
            taskId = (await mappingsOf(oauthId))[0].task_id;
        });

        afterAll(() => {
            nock.cleanAll();
            nock.enableNetConnect();
        });

        it('refuses to start for an integration that does not exist or is not in the project', async () => {
            expect((await initiateSwitch(999_999_999)).status).toBe(400);
            expect((await initiateSwitch('abc')).status).toBe(400);
        });

        it('refuses to start without the app auth type', async () => {
            expect((await initiateSwitch(oauthId, 'oauth')).status).toBe(400);
        });

        it('changes nothing when the app is not installed on the repository', async () => {
            const started = await initiateSwitch(uninstalledId);
            expect(started.status).toBe(302);
            userCanReach([{ id: Number(repoId), full_name: repoName }]);

            const response = await finishSwitch(started);

            expect(response.headers.location).toContain(`/${goalId}/integrations?oauth=switch-not-installed`);
            const row = await rowOf(uninstalledId);
            expect(row?.auth_type).toBe('oauth');
            expect(decrypt(row?.access_token_encrypted as string)).toBe('gho-old-token');
        });

        it('switches in place: same integration, same task, no stored token', async () => {
            const started = await initiateSwitch(oauthId);
            expect(started.status).toBe(302);
            expect(new URL(started.headers.location as string).searchParams.get('client_id')).toBe('Iv23-app-client');
            userCanReach([{ id: Number(repoId), full_name: repoName }]);

            const response = await finishSwitch(started);

            expect(response.headers.location).toContain(`/${goalId}/integrations?oauth=switched`);
            const row = await rowOf(oauthId);
            expect(row).toMatchObject({ auth_type: 'github_app', installation_id: SWITCH_INSTALLATION, access_token_encrypted: null, is_active: true });
            expect((await mappingsOf(oauthId)).map((m) => [m.issue_number, m.task_id])).toEqual([[1, taskId]]);
        });

        it('keeps syncing the same task through the app webhook', async () => {
            const body = {
                action: 'closed',
                installation: { id: Number(SWITCH_INSTALLATION) },
                repository: { id: Number(repoId), full_name: repoName },
                issue: { number: 1, title: 'Before the switch', body: null },
            };
            expect((await appWebhook(body)).status).toBe(200);

            expect((await mappingsOf(oauthId))[0]).toMatchObject({ task_id: taskId, issue_state: 'closed' });
            expect((await tasksOfGoal(goalId)).find((t) => t.id === taskId)?.complete).toBe(true);
        });

        it('no longer accepts the old per-repository webhook', async () => {
            const body = { action: 'reopened', repository: { full_name: repoName }, issue: { number: 1, title: 'Before the switch', body: null } };
            const response = await post('/module/integrations/webhook/github', body, signed(body, 'issues', oauthHookSecret));
            expect(response.status).toBe(404);
            expect((await mappingsOf(oauthId))[0].issue_state).toBe('closed');
        });

        it('refuses to switch an integration twice', async () => {
            expect((await initiateSwitch(oauthId)).status).toBe(400);
        });
    });
});
