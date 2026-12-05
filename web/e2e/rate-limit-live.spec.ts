import { test, expect, type APIRequestContext } from '@playwright/test'
import { INBOX_COLLEAGUE, INBOX_OWNER } from './fixtures/auth'
import { E2E_LIMITED_API_URL, E2E_LIMITED_WEB_URL } from './e2e-env'
import { login, setEnglishLocale } from './test-helpers'
import type { RateLimitLiveAnswer, RateLimitLiveCaller, RateLimitLiveTokenArgs } from './rate-limit-live.spec.types'

// The request limits as they work in a real installation: the API image runs two PM2 workers that share the
// counters through Redis. Needs the "limited" pair of e2e/docker-compose.yml, whose limits are low enough to reach:
// 20 requests a minute for an API token, 60 for a user, 30 for a caller without a session.
//
// Counters live for a minute. So that a run does not meet the counters of the run before it, every run makes
// API tokens of its own and names a client address of its own (that API trusts X-Forwarded-For). The tokens of
// one user also share a limit of 60 a minute, so the tests take their tokens from different users: two runs in
// one minute then stay under it.
const LIMITED_API_URL = E2E_LIMITED_API_URL
const LIMITED_WEB_URL = E2E_LIMITED_WEB_URL
const TOKEN_LIMIT = 20
const ANONYMOUS_LIMIT = 30
const octet = () => 1 + Math.floor(Math.random() * 250)
const address = () => ({ 'X-Forwarded-For': `10.${octet()}.${octet()}.${octet()}` })
const RUN_ADDRESS = address()

async function newApiToken(args: RateLimitLiveTokenArgs): Promise<RateLimitLiveCaller> {
  const { request, owner } = args
  const signedIn = await request.post(`${LIMITED_API_URL}/module/auth/login`, { form: owner, headers: RUN_ADDRESS })
  expect(signedIn.status()).toBe(200)
  const session = { ...RUN_ADDRESS, Authorization: `Bearer ${(await signedIn.json()).access}` }
  const created = await request.post(`${LIMITED_API_URL}/module/api-tokens`, { data: { name: `rate limit e2e ${Date.now()}` }, headers: session })
  expect(created.status()).toBe(200)
  return { headers: { ...RUN_ADDRESS, Authorization: `Bearer ${(await created.json()).response.token}` } }
}

async function ask(request: APIRequestContext, caller: RateLimitLiveCaller): Promise<RateLimitLiveAnswer> {
  const response = await request.get(`${LIMITED_API_URL}/module/goals`, { headers: caller.headers })
  return { status: response.status(), remaining: Number(response.headers()['ratelimit-remaining']) }
}

test.describe('Request limits of a running installation', () => {
  test.skip(!LIMITED_API_URL || !LIMITED_WEB_URL, 'needs the low-limit API of e2e/docker-compose.yml, which the dev setup (E2E_DEV=1) does not have')
  test.describe.configure({ mode: 'serial' })

  test('one limit holds for a caller whichever worker of the API answers, and the refusal says how long to wait', async ({ request }) => {
    const token = await newApiToken({ request, owner: INBOX_OWNER })

    const answers: RateLimitLiveAnswer[] = []
    for (let index = 0; index < TOKEN_LIMIT + 5; index++) answers.push(await ask(request, token))
    const refused = await request.get(`${LIMITED_API_URL}/module/goals`, { headers: token.headers })

    // counted apart, the two workers would let through more than one limit before refusing
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(TOKEN_LIMIT)
    expect(answers.slice(TOKEN_LIMIT).map((answer) => answer.status)).toEqual(Array(5).fill(429))
    expect(answers[0].remaining).toBe(TOKEN_LIMIT - 1)
    expect(answers[TOKEN_LIMIT - 1].remaining).toBe(0)
    expect(refused.status()).toBe(429)
    expect(refused.headers()['ratelimit-scope']).toBe('token')
    expect(Number(refused.headers()['retry-after'])).toBeGreaterThan(0)
    expect(Number(refused.headers()['retry-after'])).toBeLessThanOrEqual(60)
  })

  test('a caller who used up the limit does not slow down another one', async ({ request }) => {
    const greedy = await newApiToken({ request, owner: INBOX_COLLEAGUE })
    const calm = await newApiToken({ request, owner: INBOX_OWNER })
    for (let index = 0; index < TOKEN_LIMIT + 1; index++) await ask(request, greedy)

    expect((await ask(request, greedy)).status).toBe(429)
    expect((await ask(request, calm)).status).toBe(200)
  })

  test('a caller without a session is held to the limit of the address', async ({ request }) => {
    const stranger = address()
    const statuses: number[] = []
    for (let index = 0; index < ANONYMOUS_LIMIT + 5; index++) statuses.push((await request.get(`${LIMITED_API_URL}/module/goals`, { headers: stranger })).status())
    const refused = await request.get(`${LIMITED_API_URL}/module/goals`, { headers: stranger })
    const elsewhere = await request.get(`${LIMITED_API_URL}/module/goals`, { headers: address() })

    expect(statuses.filter((status) => status === 401)).toHaveLength(ANONYMOUS_LIMIT)
    expect(statuses.slice(ANONYMOUS_LIMIT)).toEqual(Array(5).fill(429))
    expect(refused.headers()['ratelimit-scope']).toBe('anonymous')
    expect(elsewhere.status()).toBe(401)
  })

  test('the app shows the wait when the API refuses it', async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: address() })
    const page = await context.newPage()
    await page.goto(`${LIMITED_WEB_URL}/`)
    await setEnglishLocale(page)
    await page.reload()
    await login(page)
    const banner = page.getByTestId('rate-limit-banner')
    // signed in, or refused already: the user of this test may still be over the limit from a run a moment ago
    await Promise.race([page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 }), banner.waitFor({ timeout: 15000 })])

    await expect(async () => {
      await page.reload()
      await expect(banner).toBeVisible({ timeout: 1500 })
    }).toPass({ timeout: 45_000 })

    await expect(banner).toContainText(/\d+/)
    await context.close()
  })
})
