import { test, expect, request as pwRequest, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { format, getDay, isWeekend, parseISO } from 'date-fns'
import { CALENDAR_SINGLE_USER } from './fixtures/auth'
import { setEnglishLocale } from './test-helpers'
import { E2E_API_URL } from './e2e-env'
import type {
  SingleOrgE2eDragArgs,
  SingleOrgE2eListboxArgs,
  SingleOrgE2eOpenArgs,
  SingleOrgE2eOrganization,
  SingleOrgE2eRequestArgs,
  SingleOrgE2eTask,
  SingleOrgE2eTaskArgs,
} from './main-calendar-single-org.spec.types'

/**
 * Issue #161 must leave the main screen calendar of someone with one organization as it was: no "All
 * organizations" choice, flat project lists, and the filters, dragging, adding, completing, the undated panel and
 * moving a task between projects working as before.
 */
const API_URL = E2E_API_URL
const today = format(new Date(), 'yyyy-MM-dd')
const stamp = Date.now()
const alphaName = `Alpha ${stamp}`
const betaName = `Beta ${stamp}`

let api: APIRequestContext
let token = ''
let personal: SingleOrgE2eOrganization
let alphaId = 0
let betaId = 0
let alphaTaskId = 0
let betaTaskId = 0

async function call<T>(args: SingleOrgE2eRequestArgs): Promise<T> {
  const response = await api[args.method](`${API_URL}${args.path}`, {
    ...(args.data === undefined ? {} : { data: args.data }),
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(response.status(), `${args.method} ${args.path}`).toBe(200)
  return (await response.json()).response
}

async function createTask(args: SingleOrgE2eTaskArgs): Promise<number> {
  return (await call<{ id: number }>({ method: 'post', path: '/module/tasks', data: args })).id
}

async function storedTask(taskId: number): Promise<SingleOrgE2eTask> {
  return call<SingleOrgE2eTask>({ method: 'get', path: `/module/tasks/${taskId}` })
}

async function signIn(page: Page) {
  await page.goto('/')
  await setEnglishLocale(page)
  await page.reload()
  await page.getByRole('tab', { name: /password/i }).click()
  await page.getByTestId('login-input').fill(CALENDAR_SINGLE_USER.login)
  await page.getByTestId('password-input').fill(CALENDAR_SINGLE_USER.password)
  await page.getByTestId('sign-in-button').click()
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
}

async function openMainCalendar(args: SingleOrgE2eOpenArgs) {
  await signIn(args.page)
  await args.page.goto(`/${personal.slug}`)
  await args.page.getByTestId('main-view-calendar').click()
  await expect(args.page.locator('.tv-calendar')).toBeVisible({ timeout: 10000 })
  await args.page.getByTestId(`calendar-view-${args.view ?? 'list'}`).click()
}

async function showFilters(page: Page) {
  if (!(await page.getByTestId('main-calendar-filter-projects').locator('visible=true').count())) {
    await page.getByTestId('main-calendar-filters-toggle').click()
  }
}

// The panel remembers whether it was open
async function showUndatedPanel(page: Page) {
  const toggle = page.getByTestId('calendar-unscheduled-toggle')
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
}

// Opens a project select and returns what it lists: group headings and options in display order
async function listboxEntries(args: SingleOrgE2eListboxArgs) {
  await args.page.getByTestId(args.trigger).locator('visible=true').click()
  const listbox = args.page.getByRole('listbox')
  await expect(listbox.getByRole('option').first()).toBeVisible()
  const headings = await listbox.locator('[data-slot="label"]').count()
  const options = (await listbox.getByRole('option').allTextContents()).map((text) => text.trim())
  await args.page.keyboard.press('Escape')
  return { headings, options }
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox()
  if (!rect) throw new Error('Element is not visible')
  return rect
}

async function visibleDates(page: Page) {
  return page.locator('.tv-calendar [role="columnheader"][data-date]')
    .evaluateAll((cells) => cells.map((cell) => (cell as HTMLElement).dataset.date!))
}

const dayHeader = (page: Page, date: string) => page.locator(`.tv-calendar [role="columnheader"][data-date="${date}"]`)

async function drag(args: SingleOrgE2eDragArgs) {
  const saved = args.page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'PATCH')
  await args.page.mouse.move(args.from.x, args.from.y)
  await args.page.mouse.down()
  await args.page.mouse.move(args.to.x, args.to.y, { steps: 15 })
  await args.page.mouse.up()
  const response = await saved
  expect(response.ok()).toBe(true)
  return JSON.parse(response.request().postData()!)
}

test.describe('Main screen calendar with one organization', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(60_000)

  test.beforeAll(async () => {
    api = await pwRequest.newContext()
    const login = await api.post(`${API_URL}/module/auth/login`, {
      form: { login: CALENDAR_SINGLE_USER.login, password: CALENDAR_SINGLE_USER.password },
    })
    expect(login.status()).toBe(200)
    token = (await login.json()).access
    const userId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).userData.id
    const orgs = await call<SingleOrgE2eOrganization[]>({ method: 'get', path: '/module/organizations' })
    // The premise of the suite: this account has its personal workspace and nothing else
    expect(orgs).toHaveLength(1)
    personal = orgs.find((org) => org.isPersonal && org.ownerId === userId)!

    alphaId = (await call<{ id: number }>({ method: 'post', path: '/module/goals', data: { name: alphaName, organizationId: personal.id } })).id
    betaId = (await call<{ id: number }>({ method: 'post', path: '/module/goals', data: { name: betaName, organizationId: personal.id } })).id
    alphaTaskId = await createTask({ goalId: alphaId, description: `Alpha task ${stamp}`, startDate: today, endDate: today })
    betaTaskId = await createTask({ goalId: betaId, description: `Beta task ${stamp}`, startDate: today, endDate: today })
  })

  test.afterAll(async () => {
    for (const goalId of [alphaId, betaId]) {
      await call({ method: 'delete', path: '/module/goals', data: { goalId } }).catch(() => {})
    }
    await api.dispose()
  })

  test('offers no "All organizations" choice and lists projects without organization headings', async ({ page }) => {
    await signIn(page)
    await page.goto(`/${personal.slug}`)
    const fetched = page.waitForRequest((request) => request.method() === 'GET' && /\/module\/about\/calendar\?/.test(request.url()))
    await page.getByTestId('main-view-calendar').click()
    expect(new URL((await fetched).url()).searchParams.get('organizationId')).toBe(String(personal.id))
    await page.getByTestId('calendar-view-week').click()

    await showFilters(page)
    await expect(page.getByTestId('main-calendar-filter-weekends').locator('visible=true')).toBeVisible()
    await expect(page.getByTestId('main-calendar-all-organizations')).toHaveCount(0)

    const filter = await listboxEntries({ page, trigger: 'main-calendar-filter-projects' })
    expect(filter.headings).toBe(0)
    expect(filter.options).toEqual(expect.arrayContaining(['Inbox', alphaName, betaName]))

    await showUndatedPanel(page)
    const plan = await listboxEntries({ page, trigger: 'main-calendar-plan-project' })
    expect(plan.headings).toBe(0)
    expect(plan.options).toEqual(expect.arrayContaining([alphaName, betaName]))

    const [, day] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    const header = await box(dayHeader(page, day))
    await page.mouse.click(header.x + header.width / 2, header.y + header.height + 200)
    await expect(page.getByTestId('main-add-task-input')).toBeVisible()
    const dialog = await listboxEntries({ page, trigger: 'main-add-task-project' })
    expect(dialog.headings).toBe(0)
    expect(dialog.options).toEqual(expect.arrayContaining(['Inbox', alphaName, betaName]))
  })

  test('filters by project, hides weekends and resets', async ({ page }) => {
    await openMainCalendar({ page, view: 'week' })
    await showFilters(page)
    await expect(page.getByTestId(`calendar-task-${betaTaskId}`)).toBeVisible({ timeout: 10000 })

    await page.getByTestId('main-calendar-filter-projects').locator('visible=true').click()
    await page.getByRole('listbox').getByRole('option', { name: alphaName, exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(new RegExp(`projects=${alphaId}`))
    await expect(page.getByTestId(`calendar-task-${alphaTaskId}`)).toBeVisible()
    await expect(page.getByTestId(`calendar-task-${betaTaskId}`)).toHaveCount(0)

    const saturday = (await visibleDates(page)).find((date) => getDay(parseISO(date)) === 6)!
    await page.getByTestId('main-calendar-filter-weekends').locator('visible=true').click()
    await expect(page).toHaveURL(/weekends=hidden/)
    await expect(dayHeader(page, saturday)).toHaveCount(0)

    await page.getByTestId('main-calendar-filter-reset').locator('visible=true').click()
    await expect(page).not.toHaveURL(/projects=|weekends=/)
    await expect(page.getByTestId(`calendar-task-${betaTaskId}`)).toBeVisible()
    await expect(dayHeader(page, saturday)).toHaveCount(1)
  })

  test('moves and stretches a task in the week view', async ({ page }) => {
    await openMainCalendar({ page, view: 'week' })
    const [first, , third] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    const movedId = await createTask({ goalId: alphaId, description: `Move me ${stamp}`, startDate: first, endDate: first })
    const stretchedId = await createTask({ goalId: alphaId, description: `Stretch me ${stamp}`, startDate: first, endDate: first })
    await page.reload()

    const moved = page.getByTestId(`calendar-task-${movedId}`)
    await expect(moved).toBeVisible({ timeout: 10000 })
    const start = await box(moved)
    const target = await box(dayHeader(page, third))
    const patch = await drag({ page, from: { x: start.x + start.width / 2, y: start.y + start.height / 2 }, to: { x: target.x + target.width / 2, y: start.y + start.height / 2 } })
    expect(patch).toMatchObject({ id: movedId, startDate: third })
    expect((await storedTask(movedId)).startDate).toContain(third)

    const stretched = page.getByTestId(`calendar-task-${stretchedId}`)
    await stretched.hover()
    const edge = await box(stretched)
    const resized = await drag({ page, from: { x: edge.x + edge.width - 2, y: edge.y + edge.height / 2 }, to: { x: target.x + target.width / 2, y: edge.y + edge.height / 2 } })
    expect(resized).toMatchObject({ id: stretchedId, startDate: first, endDate: third })
  })

  test('adds a task from a day into the project picked in the dialog', async ({ page }) => {
    await openMainCalendar({ page, view: 'week' })
    const [, day] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    const header = await box(dayHeader(page, day))
    await page.mouse.click(header.x + header.width / 2, header.y + header.height + 200)

    await page.getByTestId('main-add-task-project').click()
    await page.getByRole('listbox').getByRole('option', { name: betaName, exact: true }).click()
    const description = `From the day ${stamp}`
    await page.getByTestId('main-add-task-input').fill(description)
    const created = page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'POST')
    await page.getByTestId('main-add-task-submit').click()
    const response = await created
    expect(response.ok()).toBe(true)
    expect(JSON.parse(response.request().postData()!)).toMatchObject({ goalId: betaId, description, endDate: day })

    const card = page.getByTestId(`calendar-task-${(await response.json()).response.id}`)
    await expect(card).toBeVisible({ timeout: 10000 })
    const placed = await box(card)
    expect(placed.x).toBeGreaterThanOrEqual(header.x)
    expect(placed.x).toBeLessThan(header.x + header.width)
  })

  test('completes a task from its card and names its project only', async ({ page }) => {
    const taskId = await createTask({ goalId: betaId, description: `Complete me ${stamp}`, startDate: today, endDate: today })
    await openMainCalendar({ page })
    const card = page.getByTestId(`calendar-task-${taskId}`)
    await expect(card).toBeVisible({ timeout: 10000 })
    await expect(card.getByTestId('calendar-task-project')).toHaveText(betaName)

    const saved = page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'PATCH')
    await card.getByTestId('calendar-task-complete').click()
    expect((await saved).ok()).toBe(true)
    expect((await storedTask(taskId)).complete).toBe(true)
  })

  test('hands out the undated tasks of a project onto a day', async ({ page }) => {
    const undatedId = await createTask({ goalId: alphaId, description: `Undated ${stamp}` })
    await openMainCalendar({ page, view: 'week' })
    await showUndatedPanel(page)
    await page.getByTestId('main-calendar-plan-project').locator('visible=true').click()
    await page.getByRole('listbox').getByRole('option', { name: alphaName, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`planProject=${alphaId}`))

    const source = page.getByTestId('calendar-unscheduled').locator(`[data-task-id="${undatedId}"]`)
    await expect(source).toBeVisible({ timeout: 10000 })
    const from = await box(source)
    const to = await box(dayHeader(page, today))
    await drag({ page, from: { x: from.x + from.width / 2, y: from.y + from.height / 2 }, to: { x: to.x + to.width / 2, y: to.y + to.height + 80 } })
    const stored = await storedTask(undatedId)
    expect([stored.startDate, stored.endDate].some((date) => date?.startsWith(today))).toBe(true)
  })

  test('moves a task to another project from the project list, as before', async ({ page }) => {
    const taskId = await createTask({ goalId: alphaId, description: `Relocate ${stamp}` })
    await signIn(page)
    await page.goto(`/${personal.slug}/${alphaId}/-1401`)
    await page.getByTestId(`task-item-${taskId}`).click()
    await expect(page.getByTestId('add-subtask-button')).toBeVisible({ timeout: 10000 })
    await page.getByTestId('task-detail-move-button').click()

    await page.getByTestId('task-move-target').click()
    const options = page.getByRole('listbox').getByRole('option')
    await expect(options.filter({ hasText: betaName })).toHaveCount(1)
    await expect(options.filter({ hasText: alphaName })).toHaveCount(0)
    await expect(page.getByRole('listbox').locator('[data-slot="label"]')).toHaveCount(0)
    await options.filter({ hasText: betaName }).click()

    const moved = page.waitForResponse((response) => response.url().endsWith('/module/tasks/move') && response.request().method() === 'POST')
    await page.getByTestId('task-move-submit').click()
    const response = await moved
    expect(response.ok()).toBe(true)
    const result = (await response.json()).response as { taskId: number; goalId: number }
    expect((await storedTask(result.taskId)).goalId).toBe(betaId)

    const notice = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Task moved to' })
    await expect(notice).toContainText(`Task moved to "${betaName}"`)
    await notice.getByRole('button', { name: 'Open' }).click()
    await expect(page).toHaveURL(new RegExp(`/${personal.slug}/${betaId}/`))
  })

  // Someone who turned the mode on while in two organizations and has one left keeps the stored choice, with no
  // checkbox to turn it off
  test('ignores a stored "All organizations" choice once only one organization is left', async ({ page }) => {
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('store_task_view.task_view.main-calendar-all-organizations', 'true'))
    await page.goto(`/${personal.slug}`)
    await page.getByTestId('main-view-calendar').click()
    await page.getByTestId('calendar-view-list').click()
    const card = page.getByTestId(`calendar-task-${alphaTaskId}`)
    await expect(card).toBeVisible({ timeout: 10000 })
    await showFilters(page)
    await expect(page.getByTestId('main-calendar-all-organizations')).toHaveCount(0)
    await expect(card.getByTestId('calendar-task-project')).toHaveText(alphaName)
  })
})
