import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_API_URL } from './e2e-env'
import type { HandedOverCodeArgs, HandoffBinding, SignInByEmailCodeArgs } from './login-handoff.spec.types'

// cve-20: a sign-in link handed over after SSO or a social sign-in must work only in the browser that started
// the sign-in. The identity provider is not part of the stack: the handed-over code is written as the server
// writes it, the start of an SSO sign-in is caught before it leaves the app.

const COMPOSE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'docker-compose.yml')
const VERIFIER_KEY = 'store_task_view.task_view.login_handoff_verifier'

function psql(sql: string): string {
  return execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'exec', '-T', 'db', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'tvdbuser', '-d', 'taskviewdb', '-q', '-At', '-c', sql], {
    encoding: 'utf8',
  }).trim()
}

const newEmail = (label: string) => `handoff-${label}-${randomBytes(4).toString('hex')}@e2e.test`

function binding(): HandoffBinding {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function createAccount(email: string) {
  const response = await fetch(`${E2E_API_URL}/module/auth/send-login-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  expect(response.status).toBe(200)
}

// What the SSO and social callbacks store before they redirect with ?tokens=
function handedOverCode(args: HandedOverCodeArgs): string {
  const code = randomBytes(6).toString('hex')
  psql(`UPDATE tv_auth.users SET remember_token = '${code}:${Date.now()}:${args.challenge}', login_code_attempts = 0 WHERE email = '${args.email}'`)
  return code
}

const linkFor = (code: string, email: string) => `/login?tokens=${encodeURIComponent(JSON.stringify({ code, email }))}`

async function signInByEmailCode(args: SignInByEmailCodeArgs) {
  await args.page.goto('/login')
  await args.page.getByPlaceholder(/example\.com/).fill(args.email)
  await args.page.getByRole('button', { name: /Send code|Отправить код/ }).click()
  await expect(args.page.getByPlaceholder('000000')).toBeVisible()
  const code = psql(`SELECT split_part(remember_token, ':', 1) FROM tv_auth.users WHERE email = '${args.email}'`)
  await args.page.getByPlaceholder('000000').fill(code)
  await args.page.getByRole('button', { name: /Verify & Sign in|Подтвердить и войти/ }).click()
  await expect(args.page).not.toHaveURL(/\/(login)?$/)
}

const signedInEmail = (page: Page) =>
  page.evaluate(() => {
    const token = localStorage.getItem('store_task_view.task_view.access') ?? ''
    const payload = token.split('.')[1]
    return payload ? (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).userData?.email as string) : null
  })

test.describe('Sign-in links bound to the browser that started the sign-in', () => {
  test('the code from an e-mail still signs in through the form', async ({ page }) => {
    // The form creates the account: an extra code request would hit the one-minute resend pause
    const email = newEmail('form')
    await signInByEmailCode({ page, email })
    expect(await signedInEmail(page)).toBe(email)
  })

  test('a link sent by someone else does not sign in, and keeps the session that is there', async ({ page }) => {
    const victim = newEmail('victim')
    const attacker = newEmail('attacker')
    await createAccount(attacker)
    await signInByEmailCode({ page, email: victim })

    const code = handedOverCode({ email: attacker, challenge: binding().challenge })
    await page.goto(linkFor(code, attacker))

    await expect(page.getByText(/not started in this browser|не в этом браузере/).first()).toBeVisible()
    await expect(page).not.toHaveURL(/\/(login)?(\?.*)?$/)
    expect(await signedInEmail(page)).toBe(victim)
  })

  test('a link sent by someone else does not sign in a visitor without a session either', async ({ page }) => {
    const attacker = newEmail('attacker2')
    await createAccount(attacker)
    const code = handedOverCode({ email: attacker, challenge: binding().challenge })

    await page.goto(linkFor(code, attacker))

    await expect(page.getByText(/not started in this browser|не в этом браузере/).first()).toBeVisible()
    expect(await signedInEmail(page)).toBeNull()
  })

  test('the browser that started the sign-in completes it', async ({ page }) => {
    const email = newEmail('owner')
    await createAccount(email)
    const own = binding()
    await page.goto('/login')
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [VERIFIER_KEY, own.verifier])
    const code = handedOverCode({ email, challenge: own.challenge })

    await page.goto(linkFor(code, email))

    await expect(page).not.toHaveURL(/\/(login)?(\?.*)?$/)
    expect(await signedInEmail(page)).toBe(email)
    expect(await page.evaluate((key) => localStorage.getItem(key), VERIFIER_KEY)).toBeNull()
  })

  test('starting an SSO sign-in keeps the verifier here and sends only its SHA-256', async ({ page }) => {
    await page.route('**/module/sso/providers**', (route) =>
      route.fulfill({ json: { response: { id: 777, displayName: 'Corp', protocol: 'oidc' } } }),
    )
    let started = ''
    await page.route('**/module/sso/login/**', (route) => {
      started = route.request().url()
      return route.fulfill({ status: 204, body: '' })
    })

    await page.goto('/login')
    await page.getByRole('tab', { name: 'SSO' }).click()
    await page.getByPlaceholder(/example\.com/).fill('someone@corp.example')
    await page.getByRole('button', { name: /Sign in with SSO|Войти через SSO/ }).click()
    await expect.poll(() => started).not.toBe('')

    const url = new URL(started)
    expect(url.pathname).toBe('/module/sso/login/777')
    const verifier = await page.evaluate((key) => localStorage.getItem(key), VERIFIER_KEY)
    expect(verifier).toBeTruthy()
    expect(url.searchParams.get('challenge')).toBe(createHash('sha256').update(verifier as string).digest('base64url'))
    expect(url.searchParams.get('challenge')).not.toBe(verifier)
  })
})
