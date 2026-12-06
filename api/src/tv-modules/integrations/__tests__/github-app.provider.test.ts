import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import jwt from 'jsonwebtoken'
import nock from 'nock'
import { generateKeyPairSync } from 'crypto'
import {
    createGitHubAppJwt,
    exchangeGitHubAppCode,
    fetchGitHubAppUserRepos,
    forgetGitHubAppInstallationTokens,
    getGitHubAppAuthorizeUrl,
    getGitHubAppInstallationToken,
    getGitHubAppInstallUrl,
    getGitHubAppWebhookSecret,
    isGitHubAppConfigured,
} from '../providers/github-app.provider'

const GITHUB = 'https://github.com'
const GITHUB_API = 'https://api.github.com'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const APP_ENV = {
    GITHUB_APP_CLIENT_ID: 'Iv23-app-client',
    GITHUB_APP_CLIENT_SECRET: 'app-secret',
    GITHUB_APP_SLUG: 'taskview-test',
    GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
    GITHUB_APP_WEBHOOK_SECRET: 'app-webhook-secret',
    GITHUB_APP_CALLBACK_URL: 'https://api.test/module/integrations/oauth/github/callback',
}

const repo = (id: number) => ({
    id,
    full_name: `o/r${id}`,
    name: `r${id}`,
    private: true,
    description: null,
    html_url: `${GITHUB}/o/r${id}`,
    owner: { login: 'o' },
    permissions: { admin: false, push: true, pull: true },
})
const fill = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i))

beforeAll(() => {
    nock.disableNetConnect()
})

beforeEach(() => {
    Object.assign(process.env, APP_ENV)
    delete process.env.GITHUB_APP_INSTALL_URL
    forgetGitHubAppInstallationTokens()
})

afterEach(() => {
    expect(nock.pendingMocks()).toEqual([])
    nock.cleanAll()
})

describe('configuration', () => {
    it.each(Object.keys(APP_ENV))('is off while %s is missing', (key) => {
        delete process.env[key]
        expect(isGitHubAppConfigured()).toBe(false)
        expect(getGitHubAppInstallUrl()).toBeNull()
        expect(getGitHubAppWebhookSecret()).toBeNull()
        expect(() => getGitHubAppAuthorizeUrl('s')).toThrow('not configured')
    })

    it('is on once every variable is set', () => {
        expect(isGitHubAppConfigured()).toBe(true)
        expect(getGitHubAppWebhookSecret()).toBe('app-webhook-secret')
    })

    it('points the install link at the app page on github.com', () => {
        expect(getGitHubAppInstallUrl()).toBe(`${GITHUB}/apps/taskview-test/installations/new`)
    })

    it('lets the install link be overridden', () => {
        process.env.GITHUB_APP_INSTALL_URL = 'https://ghe.test/github-apps/taskview/installations/new'
        expect(getGitHubAppInstallUrl()).toBe('https://ghe.test/github-apps/taskview/installations/new')
    })
})

describe('user authorization', () => {
    it('sends the user to the app with the state and no scope', () => {
        const url = new URL(getGitHubAppAuthorizeUrl('the-state'))
        expect(url.origin + url.pathname).toBe(`${GITHUB}/login/oauth/authorize`)
        expect(url.searchParams.get('client_id')).toBe('Iv23-app-client')
        expect(url.searchParams.get('redirect_uri')).toBe(APP_ENV.GITHUB_APP_CALLBACK_URL)
        expect(url.searchParams.get('state')).toBe('the-state')
        expect(url.searchParams.has('scope')).toBe(false)
    })

    it('exchanges the code with the app credentials', async () => {
        nock(GITHUB)
            .post('/login/oauth/access_token', {
                client_id: 'Iv23-app-client',
                client_secret: 'app-secret',
                code: 'c0de',
                redirect_uri: APP_ENV.GITHUB_APP_CALLBACK_URL,
            })
            .matchHeader('accept', 'application/json')
            .reply(200, { access_token: 'ghu_user', token_type: 'bearer' })

        expect(await exchangeGitHubAppCode('c0de')).toBe('ghu_user')
    })

    it('rejects a reply without a token', async () => {
        nock(GITHUB).post('/login/oauth/access_token').reply(200, { error: 'bad_verification_code' })
        await expect(exchangeGitHubAppCode('c0de')).rejects.toThrow('Failed to exchange GitHub App code')
    })
})

describe('app JWT', () => {
    it('is RS256, issued by the client id, backdated and short-lived', () => {
        const now = Math.floor(Date.now() / 1000)
        const payload = jwt.verify(createGitHubAppJwt(), publicKey, { algorithms: ['RS256'] }) as jwt.JwtPayload

        expect(payload.iss).toBe('Iv23-app-client')
        expect(payload.iat).toBeLessThanOrEqual(now - 59)
        expect((payload.exp as number) - now).toBeLessThanOrEqual(600)
        expect((payload.exp as number) - now).toBeGreaterThan(0)
    })
})

describe('installation tokens', () => {
    const tokenReply = (token: string, msFromNow: number) => ({ token, expires_at: new Date(Date.now() + msFromNow).toISOString() })

    it('asks for a token limited to the one repository, signed as the app', async () => {
        nock(GITHUB_API)
            .post('/app/installations/77/access_tokens', { repository_ids: [501], permissions: { issues: 'write', metadata: 'read' } })
            .matchHeader('authorization', (value) => {
                const payload = jwt.verify(String(value).replace('Bearer ', ''), publicKey, { algorithms: ['RS256'] }) as jwt.JwtPayload
                return payload.iss === 'Iv23-app-client'
            })
            .reply(201, tokenReply('ghs_one', 3600_000))

        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_one')
    })

    it('reuses a token until it is close to expiry and keeps repositories apart', async () => {
        nock(GITHUB_API).post('/app/installations/77/access_tokens', (body) => body.repository_ids[0] === 501).reply(201, tokenReply('ghs_501', 3600_000))
        nock(GITHUB_API).post('/app/installations/77/access_tokens', (body) => body.repository_ids[0] === 502).reply(201, tokenReply('ghs_502', 3600_000))

        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_501')
        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_501')
        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '502' })).toBe('ghs_502')
    })

    it('requests a new token when the cached one is about to expire', async () => {
        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(201, tokenReply('ghs_old', 60_000))
        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(201, tokenReply('ghs_new', 3600_000))

        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_old')
        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_new')
    })

    it('drops the tokens of a removed installation only', async () => {
        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(201, tokenReply('ghs_77', 3600_000))
        nock(GITHUB_API).post('/app/installations/78/access_tokens').reply(201, tokenReply('ghs_78', 3600_000))
        await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })
        await getGitHubAppInstallationToken({ installationId: '78', repositoryId: '601' })

        forgetGitHubAppInstallationTokens('77')

        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(201, tokenReply('ghs_77_again', 3600_000))
        expect(await getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).toBe('ghs_77_again')
        expect(await getGitHubAppInstallationToken({ installationId: '78', repositoryId: '601' })).toBe('ghs_78')
    })

    it('surfaces a refusal from GitHub', async () => {
        nock(GITHUB_API).post('/app/installations/77/access_tokens').reply(404, { message: 'Not Found' })
        await expect(getGitHubAppInstallationToken({ installationId: '77', repositoryId: '501' })).rejects.toThrow()
    })
})

describe('repositories the connecting user can reach', () => {
    it('walks every installation with the user token and tags each repository with its installation', async () => {
        nock(GITHUB_API)
            .get('/user/installations').query({ per_page: 100, page: 1 })
            .matchHeader('authorization', 'Bearer ghu_user')
            .reply(200, { total_count: 3, installations: [{ id: 77 }, { id: 78, suspended_at: '2026-01-01T00:00:00Z' }, { id: 79, suspended_at: null }] })
        nock(GITHUB_API)
            .get('/user/installations/77/repositories').query({ per_page: 100, page: 1 })
            .matchHeader('authorization', 'Bearer ghu_user')
            .reply(200, { total_count: 1, repositories: [repo(501)] })
        nock(GITHUB_API)
            .get('/user/installations/79/repositories').query({ per_page: 100, page: 1 })
            .reply(200, { total_count: 1, repositories: [repo(901)] })

        const repos = await fetchGitHubAppUserRepos('ghu_user')

        expect(repos.map((r) => [r.id, r.installationId])).toEqual([[501, '77'], [901, '79']])
        expect(repos[0]).toEqual({
            id: 501,
            full_name: 'o/r501',
            name: 'r501',
            private: true,
            description: null,
            html_url: `${GITHUB}/o/r501`,
            installationId: '77',
            canManageIssues: true,
        })
    })

    it.each([
        [{ pull: true }, false],
        [{ pull: true, triage: true }, true],
        [{ pull: true, push: true }, true],
        [{ admin: true }, true],
        [undefined, false],
    ])('marks a repository with permissions %j as manageable: %s', async (permissions, expected) => {
        nock(GITHUB_API).get('/user/installations').query(true).reply(200, { installations: [{ id: 77 }] })
        nock(GITHUB_API).get('/user/installations/77/repositories').query(true)
            .reply(200, { repositories: [{ ...repo(501), permissions }] })

        expect((await fetchGitHubAppUserRepos('ghu_user'))[0].canManageIssues).toBe(expected)
    })

    it('pages through a long repository list', async () => {
        nock(GITHUB_API).get('/user/installations').query(true).reply(200, { installations: [{ id: 77 }] })
        nock(GITHUB_API)
            .get('/user/installations/77/repositories').query({ per_page: 100, page: 1 })
            .reply(200, { repositories: fill(100, (i) => repo(i + 1)) })
        nock(GITHUB_API)
            .get('/user/installations/77/repositories').query({ per_page: 100, page: 2 })
            .reply(200, { repositories: [repo(101)] })

        expect(await fetchGitHubAppUserRepos('ghu_user')).toHaveLength(101)
    })

    it('returns nothing for a user without installations', async () => {
        nock(GITHUB_API).get('/user/installations').query(true).reply(200, { total_count: 0, installations: [] })
        expect(await fetchGitHubAppUserRepos('ghu_user')).toEqual([])
    })
})
