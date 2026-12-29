import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jwt from 'jsonwebtoken'
import nock from 'nock'
import { generateKeyPairSync } from 'crypto'
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas'

const repositoryMock = {
    fetchUnlinkedTasksBySourceUrls: vi.fn(),
    linkTaskToIssue: vi.fn(),
    fetchById: vi.fn(),
    fetchMappingsByIntegrationId: vi.fn(),
    fetchMappingByTaskId: vi.fn(),
    fetchMappingByIssueNumber: vi.fn(),
    backfillSourceUrls: vi.fn(),
    updateTaskComplete: vi.fn(),
    updateMappingState: vi.fn(),
    updateTaskTitleAndNote: vi.fn(),
    updateTaskSourceUrl: vi.fn(),
    createTaskAndMapping: vi.fn(),
    createTasksAndMappingsBatch: vi.fn(),
    updateLastSyncedAt: vi.fn(),
    updateWebhook: vi.fn(),
    updateRepoVisibility: vi.fn(),
    existsRepoInProject: vi.fn(),
    updateRepo: vi.fn(),
    connectGitHubAppRepo: vi.fn(),
    deactivateByInstallation: vi.fn(),
    deactivateByInstallationRepos: vi.fn(),
    switchToGitHubApp: vi.fn(),
    delete: vi.fn(),
    fetchUserLogin: vi.fn(),
    fetchProjectOrgSlug: vi.fn(),
    fetchOtherGitHubOAuthTokens: vi.fn(),
}

vi.mock('../IntegrationsRepository', () => ({
    IntegrationsRepository: vi.fn(() => repositoryMock),
}))

const { IntegrationsManager } = await import('../IntegrationsManager')
const { encrypt } = await import('../../../utils/crypto')
const { forgetGitHubAppInstallationTokens } = await import('../providers/github-app.provider')
type AppUserStub = ConstructorParameters<typeof IntegrationsManager>[0]

const GITHUB = 'https://github.com'
const GITHUB_API = 'https://api.github.com'

const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const userStub = { tasksManager: { repository: {} } } as unknown as AppUserStub

const pending = (overrides: Partial<IntegrationsSchemaTypeForSelect> = {}): IntegrationsSchemaTypeForSelect => ({
    id: 21,
    provider: 'github',
    authType: 'github_app',
    installationId: null,
    accessTokenEncrypted: encrypt('ghu_user'),
    refreshTokenEncrypted: null,
    repoExternalId: null,
    repoFullName: null,
    projectId: 42,
    webhookId: null,
    webhookSecretEncrypted: null,
    isActive: true,
    lastSyncedAt: null,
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
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
})

const connected = (overrides: Partial<IntegrationsSchemaTypeForSelect> = {}) => pending({
    installationId: '77',
    accessTokenEncrypted: null,
    repoExternalId: '501',
    repoFullName: 'o/r501',
    ...overrides,
})

const ghRepo = (id: number, permissions: Record<string, boolean> = { push: true, pull: true }) => ({
    permissions,
    id,
    full_name: `o/r${id}`,
    name: `r${id}`,
    private: true,
    description: null,
    html_url: `${GITHUB}/o/r${id}`,
})

const userReposOf = (installationId: number, repos: ReturnType<typeof ghRepo>[]) => {
    nock(GITHUB_API).get('/user/installations').query(true)
        .matchHeader('authorization', 'Bearer ghu_user')
        .reply(200, { installations: [{ id: installationId }] })
    nock(GITHUB_API).get(`/user/installations/${installationId}/repositories`).query(true)
        .matchHeader('authorization', 'Bearer ghu_user')
        .reply(200, { repositories: repos })
}

const installationTokenFor = (repositoryId: number, token = 'ghs_install') =>
    nock(GITHUB_API)
        .post('/app/installations/77/access_tokens', (body) => body.repository_ids[0] === repositoryId && body.permissions.issues === 'write')
        .reply(201, { token, expires_at: new Date(Date.now() + 3600_000).toISOString() })

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

let manager: InstanceType<typeof IntegrationsManager>

beforeAll(() => {
    nock.disableNetConnect()
    Object.assign(process.env, {
        JWT_SIGN: 'unit-test-secret',
        ENCRYPTION_KEY: 'ab'.repeat(32),
        API_URL: 'https://api.test',
        GITHUB_INTEGRATION_CLIENT_ID: 'gh-oauth-client',
        GITHUB_INTEGRATION_CLIENT_SECRET: 'gh-oauth-secret',
        GITHUB_INTEGRATION_CALLBACK_URL: 'https://api.test/module/integrations/oauth/github/callback',
        GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
        GITHUB_APP_CLIENT_SECRET: 'app-secret',
        GITHUB_APP_SLUG: 'taskview-test',
        GITHUB_APP_PRIVATE_KEY: privateKey,
        GITHUB_APP_WEBHOOK_SECRET: 'app-webhook-secret',
        GITHUB_APP_CALLBACK_URL: 'https://api.test/module/integrations/oauth/github/callback',
    })
    manager = new IntegrationsManager(userStub)
})

beforeEach(() => {
    vi.clearAllMocks()
    forgetGitHubAppInstallationTokens()
    for (const fn of Object.values(repositoryMock)) fn.mockResolvedValue(true)
    repositoryMock.fetchMappingsByIntegrationId.mockResolvedValue([])
    repositoryMock.fetchUnlinkedTasksBySourceUrls.mockResolvedValue([])
    repositoryMock.existsRepoInProject.mockResolvedValue(false)
    repositoryMock.fetchOtherGitHubOAuthTokens.mockResolvedValue([])
    repositoryMock.createTasksAndMappingsBatch.mockImplementation(async (items: unknown[]) => items.length)
})

afterEach(() => {
    const pendingMocks = nock.pendingMocks()
    nock.cleanAll()
    expect(pendingMocks).toEqual([])
})

describe('starting the flow', () => {
    it('sends a GitHub App flow to the app client and records the auth type in the state', () => {
        const url = new URL(manager.getOAuthUrl({ provider: 'github', projectId: 42, userId: 7, nonce: 'a'.repeat(64), authType: 'github_app' }))
        const payload = jwt.verify(url.searchParams.get('state') as string, process.env.JWT_SIGN as string) as Record<string, unknown>

        expect(url.searchParams.get('client_id')).toBe('Iv23-app-client')
        expect(url.searchParams.has('scope')).toBe(false)
        expect(payload.authType).toBe('github_app')
    })

    it('keeps the OAuth flow on the OAuth client with the repo scope', () => {
        const url = new URL(manager.getOAuthUrl({ provider: 'github', projectId: 42, userId: 7, nonce: 'a'.repeat(64), authType: 'oauth' }))
        expect(url.searchParams.get('client_id')).toBe('gh-oauth-client')
        expect(url.searchParams.get('scope')).toBe('repo')
    })
})

describe('choosing a repository', () => {
    it('lists the repositories the connecting user can reach through the app', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        userReposOf(77, [ghRepo(501), ghRepo(502)])

        const repos = await manager.fetchRepos(21)

        expect(repos.map((r) => r.fullName)).toEqual(['o/r501', 'o/r502'])
        expect(repos[0]).toEqual({ id: 501, fullName: 'o/r501', name: 'r501', isPrivate: true, description: null, url: `${GITHUB}/o/r501` })
    })

    it('lists nothing once the integration is connected and the user token is gone', async () => {
        repositoryMock.fetchById.mockResolvedValue(connected())
        expect(await manager.fetchRepos(21)).toEqual([])
    })

    it('connects with the installation and the name GitHub reports, not the ones the client sent', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        repositoryMock.connectGitHubAppRepo.mockResolvedValue({ id: 21 })
        userReposOf(77, [ghRepo(501)])

        const result = await manager.selectRepo({ integrationId: 21, repoFullName: 'victim/private', repoExternalId: '501' })
        await settle()

        expect(result).toEqual({ id: 21 })
        expect(repositoryMock.connectGitHubAppRepo).toHaveBeenCalledWith({
            integrationId: 21,
            repoFullName: 'o/r501',
            repoExternalId: '501',
            installationId: '77',
            repoVisibility: 'private',
        })
        expect(repositoryMock.updateRepo).not.toHaveBeenCalled()
        expect(repositoryMock.updateWebhook).not.toHaveBeenCalled()
    })

    it('refuses a repository the user cannot reach through the app', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        userReposOf(77, [ghRepo(501)])

        expect(await manager.selectRepo({ integrationId: 21, repoFullName: 'o/r999', repoExternalId: '999' })).toBe(false)
        expect(repositoryMock.connectGitHubAppRepo).not.toHaveBeenCalled()
    })

    it('hides and refuses a repository the user can only read', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        userReposOf(77, [ghRepo(501, { pull: true })])
        expect(await manager.fetchRepos(21)).toEqual([])

        userReposOf(77, [ghRepo(501, { pull: true })])
        expect(await manager.selectRepo({ integrationId: 21, repoFullName: 'o/r501', repoExternalId: '501' })).toBe(false)
        expect(repositoryMock.connectGitHubAppRepo).not.toHaveBeenCalled()
    })

    it('reports failure when another request connected the integration first', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        repositoryMock.connectGitHubAppRepo.mockResolvedValue(false)
        userReposOf(77, [ghRepo(501)])

        expect(await manager.selectRepo({ integrationId: 21, repoFullName: 'o/r501', repoExternalId: '501' })).toBe(false)
        await settle()
        expect(repositoryMock.createTasksAndMappingsBatch).not.toHaveBeenCalled()
    })

    it('refuses a repository already connected to the project', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending())
        repositoryMock.existsRepoInProject.mockResolvedValue(true)
        userReposOf(77, [ghRepo(501)])

        expect(await manager.selectRepo({ integrationId: 21, repoFullName: 'o/r501', repoExternalId: '501' })).toBe(false)
        expect(repositoryMock.connectGitHubAppRepo).not.toHaveBeenCalled()
    })

    it('refuses to re-point an integration that is already connected', async () => {
        repositoryMock.fetchById.mockResolvedValue(connected())

        expect(await manager.selectRepo({ integrationId: 21, repoFullName: 'o/r502', repoExternalId: '502' })).toBe(false)
        expect(repositoryMock.connectGitHubAppRepo).not.toHaveBeenCalled()
    })
})

describe('working through the installation', () => {
    it('syncs issues with an installation token scoped to the repository', async () => {
        repositoryMock.fetchById.mockResolvedValue(connected())
        installationTokenFor(501)
        nock(GITHUB_API).get('/repos/o/r501/issues').query(true)
            .matchHeader('authorization', 'Bearer ghs_install')
            .reply(200, [{ number: 1, title: 'One', body: null, state: 'open', html_url: '' }])

        expect(await manager.syncIssues(21)).toBe(1)
    })

    it('does not sync when GitHub refuses the installation token', async () => {
        repositoryMock.fetchById.mockResolvedValue(connected())
        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(404, { message: 'Not Found' })

        expect(await manager.syncIssues(21)).toBe(0)
        expect(repositoryMock.createTasksAndMappingsBatch).not.toHaveBeenCalled()
    })

    it('does not sync a pending integration with the user token', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending({ repoFullName: 'o/r501' }))
        expect(await manager.syncIssues(21)).toBe(0)
    })

    it('closes the issue on GitHub when the task is completed', async () => {
        repositoryMock.fetchMappingByTaskId.mockResolvedValue({ id: 5, taskId: 9, issueNumber: 3, issueState: 'open', integration: connected() })
        installationTokenFor(501)
        nock(GITHUB_API).patch('/repos/o/r501/issues/3', { state: 'closed' })
            .matchHeader('authorization', 'Bearer ghs_install')
            .reply(200, {})

        expect(await manager.onTaskCompleteChanged(9, true)).toBe(true)
        expect(repositoryMock.updateMappingState).toHaveBeenCalledWith(5, 'closed')
    })
})

describe('switching an OAuth integration to the app', () => {
    const oauth = (overrides: Partial<IntegrationsSchemaTypeForSelect> = {}) => pending({
        authType: 'oauth',
        accessTokenEncrypted: encrypt('gho_old'),
        repoExternalId: '501',
        repoFullName: 'o/r501',
        webhookId: '9001',
        webhookSecretEncrypted: encrypt('hook-secret'),
        ...overrides,
    })
    const payload = { userId: 7, projectId: 42, provider: 'github' as const, nonceHash: 'x', authType: 'github_app' as const, switchIntegrationId: 21 }
    const exchange = () => nock(GITHUB).post('/login/oauth/access_token').reply(200, { access_token: 'ghu_user' })
    const oldHookRemoved = () => nock(GITHUB_API).delete('/repos/o/r501/hooks/9001').matchHeader('authorization', 'Bearer gho_old').reply(204)
    const oldTokenRevoked = () => nock(GITHUB_API)
        .delete('/applications/gh-oauth-client/token', { access_token: 'gho_old' })
        .basicAuth({ user: 'gh-oauth-client', pass: 'gh-oauth-secret' })
        .reply(204)

    beforeEach(() => {
        repositoryMock.fetchUserLogin.mockResolvedValue('owner')
        repositoryMock.fetchProjectOrgSlug.mockResolvedValue('acme')
    })

    it('keeps the integration, binds it to the installation and removes the old repository webhook', async () => {
        repositoryMock.fetchById.mockResolvedValueOnce(oauth()).mockResolvedValue(connected())
        exchange()
        userReposOf(77, [ghRepo(501)])
        oldHookRemoved()
        oldTokenRevoked()
        installationTokenFor(501)
        nock(GITHUB_API).get('/repos/o/r501/issues').query(true).reply(200, [])

        const result = await manager.completeSwitchCallback({ code: 'c0de', payload })
        await settle()

        expect(result).toEqual({ projectId: 42, orgSlug: 'acme', result: 'switched' })
        expect(repositoryMock.switchToGitHubApp).toHaveBeenCalledWith({
            integrationId: 21,
            repoFullName: 'o/r501',
            repoExternalId: '501',
            installationId: '77',
        })
    })

    it('refuses when the stored repository id belongs to a different repository than the name', async () => {
        repositoryMock.fetchById.mockResolvedValue(oauth({ repoExternalId: '999' }))
        exchange()
        userReposOf(77, [ghRepo(501)])

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('not_switchable')
        expect(repositoryMock.switchToGitHubApp).not.toHaveBeenCalled()
    })

    it('refuses when the repository is already connected to the project by another integration', async () => {
        repositoryMock.fetchById.mockResolvedValue(oauth())
        repositoryMock.existsRepoInProject.mockResolvedValue(true)
        exchange()
        userReposOf(77, [ghRepo(501)])

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('not_switchable')
        expect(repositoryMock.switchToGitHubApp).not.toHaveBeenCalled()
    })

    it('matches by name when the integration never stored the repository id', async () => {
        repositoryMock.fetchById.mockResolvedValueOnce(oauth({ repoExternalId: null, repoFullName: 'O/R501', webhookId: null })).mockResolvedValue(undefined)
        exchange()
        userReposOf(77, [ghRepo(501)])
        oldTokenRevoked()

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('switched')
        expect(repositoryMock.switchToGitHubApp).toHaveBeenCalledWith(expect.objectContaining({ repoExternalId: '501', installationId: '77' }))
    })

    it('still switches when the old webhook can not be removed', async () => {
        repositoryMock.fetchById.mockResolvedValueOnce(oauth()).mockResolvedValue(undefined)
        exchange()
        userReposOf(77, [ghRepo(501)])
        nock(GITHUB_API).delete('/repos/o/r501/hooks/9001').reply(404, { message: 'Not Found' })
        nock(GITHUB_API).delete('/applications/gh-oauth-client/token').reply(422, { message: 'Validation Failed' })

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('switched')
    })

    it.each([
        ['the app is not installed on the repository', [ghRepo(999)]],
        ['the user can only read the repository', [ghRepo(501, { pull: true })]],
    ])('changes nothing when %s', async (_name, repos) => {
        repositoryMock.fetchById.mockResolvedValue(oauth())
        exchange()
        userReposOf(77, repos)

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('app_not_installed')
        expect(repositoryMock.switchToGitHubApp).not.toHaveBeenCalled()
    })

    it.each([
        ['belongs to another project', oauth({ projectId: 43 })],
        ['already works through the app', connected()],
        ['is not a GitHub integration', oauth({ provider: 'gitlab' })],
        ['has no repository yet', oauth({ repoFullName: null })],
    ])('refuses an integration that %s without talking to GitHub', async (_name, row) => {
        repositoryMock.fetchById.mockResolvedValue(row)

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('not_switchable')
        expect(await manager.canSwitchToGitHubApp({ integrationId: 21, projectId: 42 })).toBe(false)
        expect(repositoryMock.switchToGitHubApp).not.toHaveBeenCalled()
    })

    it('reports failure when the row was switched or removed meanwhile', async () => {
        repositoryMock.fetchById.mockResolvedValue(oauth())
        repositoryMock.switchToGitHubApp.mockResolvedValue(false)
        exchange()
        userReposOf(77, [ghRepo(501)])

        expect((await manager.completeSwitchCallback({ code: 'c0de', payload })).result).toBe('not_switchable')
    })

    it('allows the switch for a connected GitHub OAuth integration of the project', async () => {
        repositoryMock.fetchById.mockResolvedValue(oauth())
        expect(await manager.canSwitchToGitHubApp({ integrationId: 21, projectId: 42 })).toBe(true)
    })
})

describe('removing an integration', () => {
    it('removes the repository webhook TaskView created and revokes the token', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending({
            authType: 'oauth', accessTokenEncrypted: encrypt('gho_old'), repoFullName: 'o/r501', webhookId: '9001',
        }))
        nock(GITHUB_API).delete('/repos/o/r501/hooks/9001').matchHeader('authorization', 'Bearer gho_old').reply(204)
        nock(GITHUB_API).delete('/applications/gh-oauth-client/token', { access_token: 'gho_old' }).reply(204)

        expect(await manager.delete({ id: 21 })).toBe(true)
        await settle()
    })

    it('keeps the token alive while another integration still works with it', async () => {
        repositoryMock.fetchById.mockResolvedValue(pending({
            authType: 'oauth', accessTokenEncrypted: encrypt('gho_old'), repoFullName: 'o/r501', webhookId: null,
        }))
        repositoryMock.fetchOtherGitHubOAuthTokens.mockResolvedValue([encrypt('gho_other'), encrypt('gho_old')])

        expect(await manager.delete({ id: 21 })).toBe(true)
        await settle()
    })

    it('leaves GitHub alone for an app integration and when nothing was deleted', async () => {
        repositoryMock.fetchById.mockResolvedValue(connected())
        expect(await manager.delete({ id: 21 })).toBe(true)

        repositoryMock.fetchById.mockResolvedValue(pending({ authType: 'oauth', repoFullName: 'o/r501', webhookId: '9001' }))
        repositoryMock.delete.mockResolvedValue(false)
        expect(await manager.delete({ id: 21 })).toBe(false)
        await settle()
    })
})

describe('installation lifecycle', () => {
    it('switches off every integration of a removed installation', async () => {
        await manager.onGitHubAppInstallationRemoved('77')
        expect(repositoryMock.deactivateByInstallation).toHaveBeenCalledWith('77')
    })

    it('switches off only the repositories taken out of an installation', async () => {
        await manager.onGitHubAppRepositoriesRemoved({ installationId: '77', repoExternalIds: ['501'] })
        expect(repositoryMock.deactivateByInstallationRepos).toHaveBeenCalledWith({ installationId: '77', repoExternalIds: ['501'] })
    })
})
