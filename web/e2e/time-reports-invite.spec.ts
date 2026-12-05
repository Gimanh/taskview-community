import { test, expect, type Page } from '@playwright/test'
import { TEST_USER } from './fixtures/auth'
import { setupAndLogin, cleanupProjects, createProjectViaApi } from './test-helpers'
import type { TimeReportsInviteE2eMember, TimeReportsInviteE2eRoleArgs } from './time-reports-invite.spec.types'
import { E2E_API_URL } from './e2e-env'

const API_URL = E2E_API_URL

async function authHeaders(page: Page) {
  const response = await page.request.post(`${API_URL}/module/auth/login`, {
    form: { login: TEST_USER.login, password: TEST_USER.password },
  })
  return { Authorization: `Bearer ${(await response.json()).access}` }
}

async function createRoleViaApi(page: Page, args: TimeReportsInviteE2eRoleArgs): Promise<number> {
  const response = await page.request.post(`${API_URL}/module/collaborationroles`, {
    data: args,
    headers: await authHeaders(page),
  })
  expect(response.status()).toBe(200)
  return (await response.json()).response.id as number
}

async function membersViaApi(page: Page, goalId: number): Promise<TimeReportsInviteE2eMember[]> {
  const response = await page.request.get(`${API_URL}/module/collaboration/${goalId}`, {
    headers: await authHeaders(page),
  })
  expect(response.status()).toBe(200)
  return (await response.json()).response
}

async function openProjectTimeReports(page: Page, projectId: number) {
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 10000 })
  const orgSlug = new URL(page.url()).pathname.split('/')[1]
  await page.goto(`/${orgSlug}/${projectId}/time-reports`)
  await expect(page.getByTestId('time-reports-invite')).toBeVisible({ timeout: 10000 })
}

test.describe('Time reports: invite', () => {
  test.setTimeout(60_000)

  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test('invites a person into the project with the chosen role', async ({ page }) => {
    const stamp = Date.now()
    const projectId = await createProjectViaApi(page, `Invite ${stamp}`)
    const roleName = `Tracker ${stamp}`
    const roleId = await createRoleViaApi(page, { goalId: projectId, roleName })
    const email = `invite-${stamp}@example.test`

    await openProjectTimeReports(page, projectId)
    await page.getByTestId('time-reports-invite').click()

    await expect(page.getByTestId('time-reports-invite-project')).toHaveCount(0)
    await expect(page.getByTestId('time-reports-invite-submit')).toBeDisabled()

    await page.getByTestId('time-reports-invite-email').fill(email)
    await page.getByTestId('time-reports-invite-roles').click()
    await page.getByRole('option', { name: roleName }).click()
    await page.keyboard.press('Escape')
    await page.getByTestId('time-reports-invite-submit').click()

    await expect(page.getByTestId('time-reports-invite-email')).toBeHidden()
    await expect(page.getByText(email).first()).toBeVisible()

    const invited = (await membersViaApi(page, projectId)).find((member) => member.email === email)
    expect(invited?.roles).toEqual([roleId])
  })

  test('keeps the invite disabled until the email is valid', async ({ page }) => {
    const projectId = await createProjectViaApi(page, `Invite check ${Date.now()}`)

    await openProjectTimeReports(page, projectId)
    await page.getByTestId('time-reports-invite').click()

    await page.getByTestId('time-reports-invite-email').fill('not-an-email')
    await expect(page.getByTestId('time-reports-invite-submit')).toBeDisabled()
    await page.getByTestId('time-reports-invite-email').fill(`valid-${Date.now()}@example.test`)
    await expect(page.getByTestId('time-reports-invite-submit')).toBeEnabled()
  })
})
