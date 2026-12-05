import { test, expect, type Page } from '@playwright/test'
import { login, setEnglishLocale } from './test-helpers'
import type { RateLimitScreensE2eRefusal } from './rate-limit-screens.spec.types'

const TOO_MANY_ATTEMPTS = 'Too many failed attempts'

async function refuseSignIn(page: Page, refusal: RateLimitScreensE2eRefusal) {
  await page.route(
    (url) => url.pathname === '/module/auth/login',
    async (route) => {
      const origin = (await route.request().headerValue('origin')) ?? '*'
      await route.fulfill({
        status: 429,
        body: 'Too many requests',
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'Retry-After, RateLimit-Scope',
          'Retry-After': '30',
          ...(refusal.scope ? { 'RateLimit-Scope': refusal.scope } : {}),
        },
      })
    },
  )
}

test.describe('Screens that have a "too many" answer of their own', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await setEnglishLocale(page)
    await page.reload()
  })

  test('sign-in refused by the request limit shows the wait, not the lockout for failed attempts', async ({ page }) => {
    await refuseSignIn(page, { scope: 'anonymous' })

    await login(page)

    await expect(page.getByTestId('rate-limit-banner')).toBeVisible()
    await expect(page.getByText(TOO_MANY_ATTEMPTS)).toHaveCount(0)
  })

  test('sign-in refused for too many failed attempts shows the lockout, not the wait of the request limit', async ({ page }) => {
    await refuseSignIn(page, {})

    await login(page)

    await expect(page.getByText(TOO_MANY_ATTEMPTS).first()).toBeVisible()
    await expect(page.getByTestId('rate-limit-banner')).toHaveCount(0)
  })
})
