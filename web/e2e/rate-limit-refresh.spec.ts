import { test, expect, type Page, type Route } from '@playwright/test'
import { setupAndLogin } from './test-helpers'
import type { RateLimitRefreshE2eAnswer } from './rate-limit-refresh.spec.types'

async function answer(route: Route, args: RateLimitRefreshE2eAnswer) {
  const origin = (await route.request().headerValue('origin')) ?? '*'
  await route.fulfill({
    status: args.status,
    body: args.status === 429 ? 'Too many requests' : 'Unauthorized',
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'Retry-After, RateLimit-Scope',
      ...(args.status === 429 ? { 'Retry-After': '30' } : {}),
      ...(args.scope ? { 'RateLimit-Scope': args.scope } : {}),
    },
  })
}

// The session token is taken for expired by the task list, so the app asks for a new one and gets this answer
async function expireSessionAndRefuseRenewal(page: Page, refusal: RateLimitRefreshE2eAnswer) {
  await page.route(
    (url) => url.pathname === '/module/tasks',
    (route) => (route.request().method() === 'GET' ? answer(route, { status: 401 }) : route.fallback()),
  )
  await page.route(
    (url) => url.pathname === '/module/auth/refresh/token',
    (route) => answer(route, refusal),
  )
  const renewal = page.waitForResponse((response) => new URL(response.url()).pathname === '/module/auth/refresh/token')
  // the label is covered by the link laid over the whole row: the click goes to that link
  await page.getByTestId('sidebar-inbox-link').locator('xpath=ancestor::*[.//a][1]//a/span').click()
  await renewal
}

test.describe('Renewal of the session answered with "too many requests"', () => {
  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
    await page.waitForURL((url) => url.pathname !== '/', { timeout: 10000 })
  })

  test('keeps the session when the refusal came from the request limit', async ({ page }) => {
    await expireSessionAndRefuseRenewal(page, { status: 429, scope: 'anonymous' })

    await expect(page.getByTestId('rate-limit-banner')).toBeVisible()
    expect(new URL(page.url()).pathname).not.toBe('/')

    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.reload()
    await expect(page.getByTestId('sidebar-inbox-link')).toBeVisible({ timeout: 10000 })
    expect(new URL(page.url()).pathname).not.toBe('/')
  })

  test('ends the session when the endpoint itself refused, without the mark of the request limit', async ({ page }) => {
    await expireSessionAndRefuseRenewal(page, { status: 429 })

    await expect(page.getByRole('tab', { name: /password/i })).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('sidebar-inbox-link')).toHaveCount(0)
    await expect(page.getByTestId('rate-limit-banner')).toHaveCount(0)
  })
})
