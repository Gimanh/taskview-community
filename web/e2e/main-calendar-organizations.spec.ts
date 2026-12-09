import { test, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test'
import { format } from 'date-fns'
import { CALENDAR_ORGS_USER } from './fixtures/auth'
import { setEnglishLocale } from './test-helpers'
import { E2E_API_URL } from './e2e-env'
import type {
  MainCalendarOrgsE2eOrganization,
  MainCalendarOrgsE2eProjectArgs,
  MainCalendarOrgsE2eRequestArgs,
  MainCalendarOrgsE2eTaskArgs,
} from './main-calendar-organizations.spec.types'

/**
 * Issue #161: someone working in several organizations wants all of their tasks in one place. The calendar
 * of the main screen shows the open organization by default and every organization when asked. A task of
 * another organization must then be as usable as one of the open organization.
 */
const API_URL = E2E_API_URL
const today = format(new Date(), 'yyyy-MM-dd')
const stamp = Date.now()

let api: APIRequestContext
let token = ''
let personalSlug = ''
let personalName = ''
let homeProjectId = 0
let agency: MainCalendarOrgsE2eOrganization
let clientProjectId = 0
let homeTaskId = 0
let clientTaskId = 0

async function call<T>(args: MainCalendarOrgsE2eRequestArgs): Promise<T> {
  const response = await api[args.method](`${API_URL}${args.path}`, {
    ...(args.data === undefined ? {} : { data: args.data }),
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(response.status(), `${args.method} ${args.path}`).toBe(200)
  return (await response.json()).response
}

async function createProject(args: MainCalendarOrgsE2eProjectArgs): Promise<number> {
  return (await call<{ id: number }>({ method: 'post', path: '/module/goals', data: args })).id
}

async function createTask(args: MainCalendarOrgsE2eTaskArgs): Promise<number> {
  return (await call<{ id: number }>({ method: 'post', path: '/module/tasks', data: { ...args, startDate: today, endDate: today } })).id
}

async function openMainCalendar(page: Page) {
  await page.goto('/')
  await setEnglishLocale(page)
  await page.reload()
  await page.getByRole('tab', { name: /password/i }).click()
  await page.getByTestId('login-input').fill(CALENDAR_ORGS_USER.login)
  await page.getByTestId('password-input').fill(CALENDAR_ORGS_USER.password)
  await page.getByTestId('sign-in-button').click()
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
  await page.goto(`/${personalSlug}`)
  await page.getByTestId('main-view-calendar').click()
  await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible({ timeout: 10000 })
}

async function showAllOrganizations(page: Page, all: boolean) {
  // The filters are rendered twice, for the desktop header and for the phone row: one of them is shown
  const toggle = page.getByTestId('main-calendar-all-organizations').locator('visible=true')
  if (!(await toggle.count())) await page.getByTestId('main-calendar-filters-toggle').click()
  if (all) await toggle.check()
  else await toggle.uncheck()
}

test.describe('Main screen calendar across organizations', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(60_000)

  test.beforeAll(async () => {
    api = await pwRequest.newContext()
    const login = await api.post(`${API_URL}/module/auth/login`, {
      form: { login: CALENDAR_ORGS_USER.login, password: CALENDAR_ORGS_USER.password },
    })
    expect(login.status()).toBe(200)
    token = (await login.json()).access

    const userId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).userData.id
    const orgs = await call<MainCalendarOrgsE2eOrganization[]>({ method: 'get', path: '/module/organizations' })
    const personal = orgs.find((org) => org.isPersonal && org.ownerId === userId)!
    personalSlug = personal.slug
    personalName = personal.name

    agency = await call<MainCalendarOrgsE2eOrganization>({
      method: 'post',
      path: '/module/organizations',
      data: { name: `Agency ${stamp}`, slug: `agency-${stamp}` },
    })

    homeProjectId = await createProject({ name: `Home ${stamp}`, organizationId: personal.id })
    clientProjectId = await createProject({ name: `Client ${stamp}`, organizationId: agency.id })
    homeTaskId = await createTask({ goalId: homeProjectId, description: `Home task ${stamp}` })
    clientTaskId = await createTask({ goalId: clientProjectId, description: `Client task ${stamp}` })
  })

  test.afterAll(async () => {
    await call({ method: 'delete', path: '/module/goals', data: { goalId: homeProjectId } }).catch(() => {})
    await call({ method: 'delete', path: '/module/goals', data: { goalId: clientProjectId } }).catch(() => {})
    await call({ method: 'delete', path: `/module/organizations/${agency.id}` }).catch(() => {})
    await api.dispose()
  })

  test('shows the open organization only, and every organization when asked, after a reload too', async ({ page }) => {
    await openMainCalendar(page)
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)

    await showAllOrganizations(page, true)
    const clientTask = page.getByTestId(`calendar-task-${clientTaskId}`)
    await expect(clientTask).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible()

    // The compact cards of the hours view leave the project out; the list names it
    await page.getByTestId('calendar-view-list').click()
    await expect(clientTask.getByTestId('calendar-task-project')).toHaveText(`Agency ${stamp} · Client ${stamp}`)

    await page.reload()
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })

    await showAllOrganizations(page, false)
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible()
  })

  test('groups the projects of the filter under their organization, the open one first', async ({ page }) => {
    await openMainCalendar(page)
    await showAllOrganizations(page, true)
    await page.getByTestId('main-calendar-filter-projects').locator('visible=true').click()

    const listbox = page.getByRole('listbox')
    await expect(listbox.getByRole('option', { name: `Client ${stamp}` })).toBeVisible()
    const entries = await listbox.locator('[data-slot="label"], [role="option"]').allTextContents()
    const at = (text: string) => entries.findIndex((entry) => entry.trim() === text)

    const homeGroup = at(personalName)
    const agencyGroup = at(`Agency ${stamp}`)
    expect(homeGroup).toBe(0)
    expect(agencyGroup).toBeGreaterThan(homeGroup)
    expect(at(`Home ${stamp}`)).toBeGreaterThan(homeGroup)
    expect(at(`Home ${stamp}`)).toBeLessThan(agencyGroup)
    expect(at(`Client ${stamp}`)).toBeGreaterThan(agencyGroup)
  })

  test('drops projects of other organizations from the filter when going back to the open one', async ({ page }) => {
    await openMainCalendar(page)
    await showAllOrganizations(page, true)
    const projectFilter = page.getByTestId('main-calendar-filter-projects').locator('visible=true')
    await projectFilter.click()
    await page.getByRole('listbox').getByRole('option', { name: `Client ${stamp}` }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(new RegExp(`projects=${clientProjectId}`))
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toHaveCount(0)

    await showAllOrganizations(page, false)

    await expect(page).not.toHaveURL(/projects=/)
    await expect(projectFilter).toHaveText('All projects')
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible()
  })

  test('hands out the undated tasks of a project of another organization, and lets go of it with the open one', async ({ page }) => {
    const undatedTaskId = (await call<{ id: number }>({
      method: 'post',
      path: '/module/tasks',
      data: { goalId: clientProjectId, description: `Client undated ${stamp}` },
    })).id
    await openMainCalendar(page)
    await showAllOrganizations(page, true)
    await page.getByTestId('calendar-view-week').click()

    await page.getByTestId('main-calendar-plan-project').locator('visible=true').click()
    await page.getByRole('listbox').getByRole('option', { name: `Client ${stamp}` }).click()
    await expect(page).toHaveURL(new RegExp(`planProject=${clientProjectId}`))

    const source = page.getByTestId('calendar-unscheduled').locator(`[data-task-id="${undatedTaskId}"]`)
    await expect(source).toBeVisible({ timeout: 10000 })
    await expect(source).toHaveClass(/cursor-grab/)
    const from = await source.boundingBox()
    // The column of the day, under its header
    const to = await page.locator(`.tv-calendar [role="columnheader"][data-date="${today}"]`).boundingBox()
    if (!from || !to) throw new Error('The task or the day is not on screen')

    const saved = page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'PATCH')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height + 80, { steps: 15 })
    await page.mouse.up()
    expect((await saved).ok()).toBe(true)
    const stored = await call<{ startDate: string | null; endDate: string | null }>({ method: 'get', path: `/module/tasks/${undatedTaskId}` })
    expect([stored.startDate, stored.endDate].some((date) => date?.startsWith(today))).toBe(true)

    await showAllOrganizations(page, false)
    await expect(page).not.toHaveURL(/planProject=/)
  })

  test('lets a task of another organization be completed and opened with its actions', async ({ page }) => {
    await openMainCalendar(page)
    await showAllOrganizations(page, true)
    const clientTask = page.getByTestId(`calendar-task-${clientTaskId}`)
    await expect(clientTask).toBeVisible({ timeout: 10000 })

    const saved = page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'PATCH')
    await clientTask.getByTestId('calendar-task-complete').click()
    expect((await saved).ok()).toBe(true)
    const stored = await call<{ complete: boolean }>({ method: 'get', path: `/module/tasks/${clientTaskId}` })
    expect(stored.complete).toBe(true)

    await clientTask.click()
    await expect(page.getByTestId('add-subtask-button')).toBeVisible({ timeout: 10000 })
  })
})
