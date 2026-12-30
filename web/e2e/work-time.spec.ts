import { readFileSync } from 'fs'
import { test, expect, type Page } from '@playwright/test'
import { WORK_TIME_USER } from './fixtures/auth'
import { setEnglishLocale } from './test-helpers'
import { E2E_API_URL } from './e2e-env'
import type { WorkTimeE2eApiArgs, WorkTimeE2eEnableArgs, WorkTimeE2eSession } from './work-time.spec.types'

/**
 * Working time records (#173) in the browser: turned off, clock in / break / clock out from the sidebar,
 * a manual entry with a break, the month view with its CSV export, and the entry form on a phone.
 */
const SLUG = 'e2e-work-time'
const MOBILE = { width: 390, height: 844 }

const pad = (value: number) => String(value).padStart(2, '0')
const localDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

async function token(page: Page): Promise<string> {
  const response = await page.request.post(`${E2E_API_URL}/module/auth/login`, {
    form: { login: WORK_TIME_USER.login, password: WORK_TIME_USER.password },
  })
  return (await response.json()).access
}

async function organizationId(args: WorkTimeE2eApiArgs): Promise<number> {
  const response = await args.page.request.get(`${E2E_API_URL}/module/organizations`, { headers: { Authorization: `Bearer ${args.token}` } })
  const orgs = (await response.json()).response as { id: number; slug: string }[]
  const org = orgs.find((item) => item.slug === SLUG)
  if (!org) throw new Error('work time organization not seeded')
  return org.id
}

async function setEnabled(args: WorkTimeE2eEnableArgs) {
  const orgId = await organizationId(args)
  const response = await args.page.request.patch(`${E2E_API_URL}/module/work-time/orgs/${orgId}/settings`, {
    headers: { Authorization: `Bearer ${args.token}` },
    data: { enabled: args.enabled },
  })
  expect(response.status()).toBe(200)
}

async function clearRecords(args: WorkTimeE2eApiArgs) {
  const orgId = await organizationId(args)
  const headers = { Authorization: `Bearer ${args.token}` }
  await args.page.request.post(`${E2E_API_URL}/module/work-time/orgs/${orgId}/clock-out`, { headers })
  const to = new Date(Date.now() + 86_400_000)
  const from = new Date(to.getTime() - 60 * 86_400_000)
  const response = await args.page.request.get(`${E2E_API_URL}/module/work-time/orgs/${orgId}/sessions`, {
    headers,
    params: { from: from.toISOString(), to: to.toISOString() },
  })
  if (response.status() !== 200) return
  for (const session of (await response.json()).response as WorkTimeE2eSession[]) {
    await args.page.request.delete(`${E2E_API_URL}/module/work-time/orgs/${orgId}/sessions/${session.id}`, { headers })
  }
}

async function signIn(page: Page) {
  await page.goto('/')
  await setEnglishLocale(page)
  await page.reload()
  await page.getByRole('tab', { name: /password/i }).click()
  await page.getByTestId('login-input').fill(WORK_TIME_USER.login)
  await page.getByTestId('password-input').fill(WORK_TIME_USER.password)
  await page.getByTestId('sign-in-button').click()
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
}

const clock = (page: Page) => page.locator('[data-testid="work-time-clock"]:visible').first()

async function clockAction(page: Page, name: string) {
  await clock(page).click()
  await page.getByRole('menuitem', { name }).click()
}

test.describe('work time', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ page }) => {
    const access = await token(page)
    await clearRecords({ page, token: access })
    await setEnabled({ page, token: access, enabled: false })
    await signIn(page)
  })

  test('shows that work time is off until an admin turns it on', async ({ page }) => {
    await page.goto(`/${SLUG}/work-time`)
    await expect(page.getByTestId('work-time-off')).toBeVisible()
    await expect(page.getByTestId('work-time-clock')).toHaveCount(0)

    await setEnabled({ page, token: await token(page), enabled: true })
    await page.reload()
    await expect(page.getByTestId('work-time-off')).toHaveCount(0)
    await expect(clock(page)).toBeVisible()
  })

  test('clocks in, takes a break and clocks out from the sidebar', async ({ page }) => {
    await setEnabled({ page, token: await token(page), enabled: true })
    await page.goto(`/${SLUG}/work-time`)

    await clockAction(page, 'Clock in')
    await expect(clock(page)).toContainText('0:00')
    const session = page.getByTestId('work-time-session')
    await expect(session).toHaveCount(1)
    await expect(session).toContainText('Running')

    await clockAction(page, 'Start break')
    await clock(page).click()
    await expect(page.getByRole('menuitem', { name: 'End break' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'End break' }).click()

    await clockAction(page, 'Clock out')
    await expect(session).not.toContainText('Running')
    await expect(session).toContainText('Breaks: 1')
    await expect(clock(page)).not.toContainText(':')
  })

  test('adds a manual entry with a break, adds the month up and exports it', async ({ page }) => {
    await setEnabled({ page, token: await token(page), enabled: true })
    await page.goto(`/${SLUG}/work-time`)

    await page.getByRole('button', { name: 'Previous day' }).click()
    await page.getByTestId('work-time-add').click()
    await page.getByTestId('work-time-form-note').fill('Client workshop')
    await page.getByTestId('work-time-form-save').click()

    const entry = page.getByTestId('work-time-session')
    await expect(entry).toHaveCount(1)
    await expect(entry).toContainText('09:00 – 17:00')
    await expect(entry).toContainText('Manual')
    await expect(entry).toContainText('Client workshop')
    await expect(page.getByTestId('work-time-day-total')).toHaveText('Worked: 8:00')

    await page.getByTestId('work-time-session-edit').click()
    await page.getByTestId('work-time-add-break').click()
    await page.getByTestId('work-time-form-save').click()
    await expect(page.getByTestId('work-time-day-total')).toHaveText('Worked: 7:30')

    await page.getByRole('tab', { name: 'Month' }).click()
    await expect(page.getByTestId('work-time-month-total')).toHaveText('Worked this month: 7:30')
    await expect(page.getByTestId('work-time-month-table').locator('tbody tr')).toHaveCount(1)

    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    const month = localDay(yesterday).slice(0, 7)
    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('work-time-export').click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe(`work-time-${month}.csv`)
    const path = await download.path()
    const content = readFileSync(path!, 'utf8')
    expect(content).toContain('Date,Start,End,Break minutes,Worked minutes,Worked hours,Source,Note')
    expect(content).toContain(`${localDay(yesterday)},`)
    expect(content).toContain(',30,450,7.50,manual,Client workshop')

    await page.getByTestId('work-time-month-table').locator('tbody tr').first().click()
    await page.getByTestId('work-time-session-delete').click()
    await page.getByTestId('work-time-delete-confirm').click()
    await expect(page.getByTestId('work-time-session')).toHaveCount(0)
  })

  test('keeps the seconds of clocked times when only the note is edited', async ({ page }) => {
    const access = await token(page)
    await setEnabled({ page, token: access, enabled: true })
    const orgId = await organizationId({ page, token: access })
    const at = (hours: number, minutes: number, seconds: number) => {
      const value = new Date()
      value.setDate(value.getDate() - 1)
      value.setHours(hours, minutes, seconds, 0)
      return value.toISOString()
    }
    const original = { startedAt: at(9, 0, 5), endedAt: at(17, 0, 30), breaks: [{ startedAt: at(12, 0, 10), endedAt: at(12, 0, 40) }] }
    const created = await page.request.post(`${E2E_API_URL}/module/work-time/orgs/${orgId}/sessions`, {
      headers: { Authorization: `Bearer ${access}` },
      data: original,
    })
    expect(created.status()).toBe(200)

    await page.goto(`/${SLUG}/work-time`)
    await page.getByRole('button', { name: 'Previous day' }).click()
    await page.getByTestId('work-time-session-edit').click()
    await expect(page.getByTestId('work-time-break')).toHaveCount(1)
    await page.getByTestId('work-time-form-note').fill('Edited later')
    await page.getByTestId('work-time-form-save').click()
    await expect(page.getByTestId('work-time-session')).toContainText('Edited later')

    const listed = await page.request.get(`${E2E_API_URL}/module/work-time/orgs/${orgId}/sessions`, {
      headers: { Authorization: `Bearer ${access}` },
      params: { from: at(0, 0, 0), to: new Date().toISOString() },
    })
    const [session] = (await listed.json()).response as WorkTimeE2eSession[]
    const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : null)
    expect(ms(session.startedAt)).toBe(ms(original.startedAt))
    expect(ms(session.endedAt)).toBe(ms(original.endedAt))
    expect(session.breaks.map((item) => [ms(item.startedAt), ms(item.endedAt)])).toEqual([[ms(original.breaks[0].startedAt), ms(original.breaks[0].endedAt)]])
  })

  test('refuses an entry that overlaps another one', async ({ page }) => {
    await setEnabled({ page, token: await token(page), enabled: true })
    await page.goto(`/${SLUG}/work-time`)
    await page.getByRole('button', { name: 'Previous day' }).click()
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByTestId('work-time-add').click()
      await page.getByTestId('work-time-form-save').click()
    }
    // the toast region is aria-hidden while the dialog is open, so the toast is found by its text
    await expect(page.getByText('The entry overlaps another entry').first()).toBeVisible()
    await expect(page.getByTestId('work-time-form-save')).toBeVisible()
  })

  test('opens the entry form full screen on a phone', async ({ page }) => {
    await setEnabled({ page, token: await token(page), enabled: true })
    await page.setViewportSize(MOBILE)
    await page.goto(`/${SLUG}/work-time`)
    await page.getByTestId('work-time-add').click()
    const save = page.getByTestId('work-time-form-save')
    await expect(save).toBeVisible()
    const dialog = page.getByRole('dialog')
    const box = await dialog.boundingBox()
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(MOBILE.width - 20)
  })
})
