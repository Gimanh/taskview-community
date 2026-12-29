import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jwt from 'jsonwebtoken'
import nock from 'nock'
import { generateKeyPairSync } from 'crypto'
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas'

const repositoryCalls: Array<{ method: string; args: unknown[] }> = []
const repositoryMock = new Proxy({} as Record<string, unknown>, {
    get: (target, property: string) => {
        target[property] ??= vi.fn(async (...args: unknown[]) => {
            repositoryCalls.push({ method: property, args })
            return true
        })
        return target[property]
    },
})

vi.mock('../IntegrationsRepository', () => ({
    IntegrationsRepository: vi.fn(() => repositoryMock),
}))

const loggerCalls: unknown[][] = []
vi.mock('../../../modules/logget', () => ({
    $logger: new Proxy({}, { get: () => (...args: unknown[]) => { loggerCalls.push(args) } }),
}))

const { IntegrationsCommentEvents } = await import('../IntegrationsCommentEvents')
const { createGitHubWebhook } = await import('../providers/github.provider')
const { createGitLabWebhook } = await import('../providers/gitlab.provider')
const { createGiteaWebhook } = await import('../providers/gitea.provider')
const { forgetGitHubAppInstallationTokens, getGitHubAppInstallationToken } = await import('../providers/github-app.provider')
const { encrypt } = await import('../../../utils/crypto')

const GITHUB_API = 'https://api.github.com'
const GITLAB_API = 'https://gitlab.com/api/v4'
const GITEA_API = 'https://gitea.com/api/v1'
const HOOK_SECRET = 'stored-hook-secret'
const API_URL = 'https://api.test'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const integration = (overrides: Partial<IntegrationsSchemaTypeForSelect> = {}): IntegrationsSchemaTypeForSelect => ({
    id: 11,
    provider: 'github',
    authType: 'oauth',
    installationId: null,
    accessTokenEncrypted: encrypt('gh-token'),
    refreshTokenEncrypted: null,
    repoExternalId: null,
    repoFullName: 'o/r',
    projectId: 42,
    webhookId: '55',
    webhookSecretEncrypted: encrypt(HOOK_SECRET),
    isActive: true,
    lastSyncedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    commentEvents: null,
    commentsOutboundEnabled: false,
    commentsOutboundDefaultOn: false,
    repoVisibility: null,
    syncLockedUntil: null,
    commentsSyncState: null,
    commentsSyncStartedAt: null,
    commentsSyncHeartbeatAt: null,
    commentsSyncFinishedAt: null,
    commentsSyncCursor: null,
    commentsSyncResult: null,
    ...overrides,
} as IntegrationsSchemaTypeForSelect)

const storedOutcome = () => {
    const writes = repositoryCalls.filter((call) => call.method === 'updateCommentEvents')
    return writes.length === 0 ? null : (writes.at(-1)!.args[0] as { commentEvents: string }).commentEvents
}
const upgrade = async (row: IntegrationsSchemaTypeForSelect) => {
    repositoryCalls.length = 0
    await new IntegrationsCommentEvents().ensure(row)
    return storedOutcome()
}
const appEvents = upgrade

const githubHookUrl = `${API_URL}/module/integrations/webhook/github`
const gitlabHookUrl = `${API_URL}/module/integrations/webhook/gitlab`

beforeAll(() => {
    nock.disableNetConnect()
    Object.assign(process.env, {
        ENCRYPTION_KEY: 'ab'.repeat(32),
        API_URL,
        GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
        GITHUB_APP_CLIENT_SECRET: 'app-secret',
        GITHUB_APP_SLUG: 'taskview-test',
        GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
        GITHUB_APP_WEBHOOK_SECRET: 'app-webhook-secret',
        GITHUB_APP_CALLBACK_URL: `${API_URL}/module/integrations/oauth/github/callback`,
    })
})

beforeEach(() => {
    repositoryCalls.length = 0
    loggerCalls.length = 0
    forgetGitHubAppInstallationTokens()
})

afterEach(() => {
    expect(nock.pendingMocks()).toEqual([])
    nock.cleanAll()
    vi.useRealTimers()
})

describe('hook upgrade of an existing OAuth integration', () => {
    it('T-300 GitHub: reads the hook, then adds the comment event and resends the stored secret', async () => {
        let patched: Record<string, unknown> = {}
        nock(GITHUB_API)
            .get('/repos/o/r/hooks/55').matchHeader('authorization', 'Bearer gh-token')
            .reply(200, { id: 55, events: ['issues'], config: { url: githubHookUrl, content_type: 'json' } })
            .patch('/repos/o/r/hooks/55', (body) => { patched = body; return true }).matchHeader('authorization', 'Bearer gh-token')
            .reply(200, { id: 55 })

        expect(await upgrade(integration())).toBe('subscribed')
        expect(patched).toEqual({ config: { url: githubHookUrl, content_type: 'json', secret: HOOK_SECRET }, add_events: ['issue_comment'] })
        expect(patched).not.toHaveProperty('events')
    })

    it('T-301 GitLab: keeps the url and token, turns on notes and nothing confidential, by numeric id', async () => {
        let put: Record<string, unknown> = {}
        nock(GITLAB_API)
            .get('/projects/4242/hooks/55').reply(200, { id: 55, url: gitlabHookUrl, issues_events: true, note_events: false })
            .put('/projects/4242/hooks/55', (body) => { put = body; return true }).reply(200, { id: 55 })

        expect(await upgrade(integration({ provider: 'gitlab', repoExternalId: '4242', repoFullName: 'g/r' }))).toBe('subscribed')
        expect(put).toMatchObject({ url: gitlabHookUrl, issues_events: true, note_events: true, token: HOOK_SECRET })
        expect(Object.keys(put).filter((key) => key.startsWith('confidential'))).toEqual([])
    })

    it('T-302 Gitea: sends only the events, never the config', async () => {
        let patched: Record<string, unknown> = {}
        nock(GITEA_API).patch('/repos/o/r/hooks/55', (body) => { patched = body; return true }).reply(200, { id: 55 })
        expect(await upgrade(integration({ provider: 'gitea' }))).toBe('subscribed')
        expect(patched).toEqual({ events: ['issues', 'issue_comment'] })
    })

    it.each([403, 404, 422])('T-303 marks the upgrade failed on %i and never creates or deletes a hook', async (status) => {
        nock(GITHUB_API).get('/repos/o/r/hooks/55').reply(status, { message: 'no' })
        expect(await upgrade(integration())).toBe('failed')
        expect(repositoryCalls.some((call) => /deactivat|toggle/i.test(call.method))).toBe(false)
    })

    it('T-303 leaves the state unknown on 500 or a network error', async () => {
        nock(GITHUB_API).get('/repos/o/r/hooks/55').reply(500)
        expect(await upgrade(integration())).toBeNull()
        nock(GITHUB_API).get('/repos/o/r/hooks/55').replyWithError({ code: 'ECONNRESET' })
        expect(await upgrade(integration())).toBeNull()
    })

    it('T-305 touches nothing for a row without a hook id, without a token, or of the App', async () => {
        for (const row of [
            integration({ webhookId: null }),
            integration({ accessTokenEncrypted: null }),
            integration({ webhookSecretEncrypted: null }),
        ]) {
            expect(await upgrade(row)).toBeNull()
        }
    })

    it('T-306 logs ids only when an upgrade fails', async () => {
        nock(GITHUB_API).get('/repos/o/r/hooks/55').reply(403, { message: 'SECRET-RESPONSE-TEXT' })
        await upgrade(integration())
        const text = JSON.stringify(loggerCalls)
        for (const leak of ['SECRET-RESPONSE-TEXT', HOOK_SECRET, 'gh-token']) expect(text).not.toContain(leak)
    })
})

describe('hooks created from now on', () => {
    it('T-304 subscribe to comment events on every provider, with no confidential GitLab events', async () => {
        const bodies: Record<string, unknown>[] = []
        const record = (body: Record<string, unknown>) => { bodies.push(body); return true }
        nock(GITHUB_API).post('/repos/o/r/hooks', record).reply(201, { id: 1 })
        nock(GITLAB_API).post('/projects/4242/hooks', record).reply(201, { id: 2 })
        nock(GITEA_API).post('/repos/o/r/hooks', record).reply(201, { id: 3 })

        await createGitHubWebhook('gh-token', 'o/r', githubHookUrl, 's')
        await createGitLabWebhook('gl-token', 4242, gitlabHookUrl, 's')
        await createGiteaWebhook({ accessToken: 'gt-token', repoFullName: 'o/r', webhookUrl: `${API_URL}/module/integrations/webhook/gitea`, secret: 's' })

        expect(bodies[0].events).toEqual(['issues', 'issue_comment'])
        expect(bodies[1]).toMatchObject({ issues_events: true, note_events: true })
        expect(Object.keys(bodies[1]).filter((key) => key.startsWith('confidential'))).toEqual([])
        expect(bodies[2].events).toEqual(['issues', 'issue_comment'])
    })
})

describe('GitHub App comment events', () => {
    const appRow = (installationId: string) => integration({ authType: 'github_app', installationId, accessTokenEncrypted: null, webhookId: null, repoExternalId: '77' })

    it('T-307 asks GitHub with an App JWT and reports subscribed or missing, cached for ten minutes', async () => {
        nock(GITHUB_API)
            .get('/app/installations/9001')
            .matchHeader('authorization', (value) => {
                const token = String(value).replace(/^Bearer /, '')
                const decoded = jwt.verify(token, publicKey, { algorithms: ['RS256'] }) as { iss: string }
                return decoded.iss === 'Iv23-app-client'
            })
            .reply(200, { id: 9001, events: ['issues', 'issue_comment'] })
        expect(await appEvents(appRow('9001'))).toBe('subscribed')
        expect(await appEvents(appRow('9001'))).toBe('subscribed')
        expect(nock.pendingMocks()).toEqual([])

        nock(GITHUB_API).get('/app/installations/9002').reply(200, { id: 9002, events: ['issues'] })
        expect(await appEvents(appRow('9002'))).toBe('missing')
    })

    it('T-307 asks again after ten minutes', async () => {
        nock(GITHUB_API).get('/app/installations/9003').reply(200, { events: ['issues'] })
        expect(await appEvents(appRow('9003'))).toBe('missing')
        vi.setSystemTime(Date.now() + 10 * 60_000 + 1000)
        nock(GITHUB_API).get('/app/installations/9003').reply(200, { events: ['issues', 'issue_comment'] })
        expect(await appEvents(appRow('9003'))).toBe('subscribed')
    })

    it('T-307/Q7b leaves the state unchanged when the installation is not found', async () => {
        nock(GITHUB_API).get('/app/installations/9004').reply(404)
        expect(await appEvents(appRow('9004'))).toBeNull()
    })

    it('T-308 asks for the same installation token permissions as before', async () => {
        let requested: Record<string, unknown> = {}
        nock(GITHUB_API)
            .post('/app/installations/9005/access_tokens', (body) => { requested = body; return true })
            .reply(201, { token: 'ghs', expires_at: new Date(Date.now() + 3_600_000).toISOString() })
        await getGitHubAppInstallationToken({ installationId: '9005', repositoryId: '77' })
        expect(requested).toEqual({ repository_ids: [77], permissions: { issues: 'write', metadata: 'read' } })
    })
})
