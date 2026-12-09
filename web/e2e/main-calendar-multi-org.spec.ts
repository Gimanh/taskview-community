import { test, expect, request as pwRequest, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { format, isWeekend, parseISO } from 'date-fns'
import { CALENDAR_MULTI_USER, CALENDAR_PEER_USER } from './fixtures/auth'
import { setEnglishLocale } from './test-helpers'
import { E2E_API_URL } from './e2e-env'
import type {
  MultiOrgE2eAccount,
  MultiOrgE2eCredentials,
  MultiOrgE2eDragArgs,
  MultiOrgE2eMember,
  MultiOrgE2eMoveArgs,
  MultiOrgE2eMoveResult,
  MultiOrgE2eOpenArgs,
  MultiOrgE2eOrganization,
  MultiOrgE2ePermission,
  MultiOrgE2eProjectArgs,
  MultiOrgE2eRequestArgs,
  MultiOrgE2eSwitchArgs,
  MultiOrgE2eTask,
  MultiOrgE2eTaskArgs,
  MultiOrgE2eToggleArgs,
} from './main-calendar-multi-org.spec.types'

/**
 * Issue #161, around the "All organizations" mode of the main screen calendar: the open organization only
 * while it is off (as before), every organization of the user while it is on, and a task of another
 * organization as usable as one of the open organization, within the rights the user has there.
 */
const API_URL = E2E_API_URL
const today = format(new Date(), 'yyyy-MM-dd')
const stamp = Date.now()

let api: APIRequestContext
let me: MultiOrgE2eAccount
let peer: MultiOrgE2eAccount
let agency: MultiOrgE2eOrganization
let homeProjectId = 0
let clientProjectId = 0
let clientTargetProjectId = 0
let sharedProjectId = 0
let homeTaskId = 0
let clientTaskId = 0
let sharedTaskId = 0

const homeName = `Home ${stamp}`
const clientName = `Client ${stamp}`
const clientTargetName = `Client target ${stamp}`
const sharedName = `Shared ${stamp}`
const agencyName = `Agency M ${stamp}`

async function call<T>(args: MultiOrgE2eRequestArgs): Promise<T> {
  const response = await api[args.method](`${API_URL}${args.path}`, {
    ...(args.data === undefined ? {} : { data: args.data }),
    headers: { Authorization: `Bearer ${args.token}` },
  })
  expect(response.status(), `${args.method} ${args.path}: ${await response.text()}`).toBe(200)
  return (await response.json()).response
}

async function accountFor(user: MultiOrgE2eCredentials): Promise<MultiOrgE2eAccount> {
  const login = await api.post(`${API_URL}/module/auth/login`, { form: { login: user.login, password: user.password } })
  expect(login.status()).toBe(200)
  const token = (await login.json()).access as string
  const userData = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).userData
  const orgs = await call<MultiOrgE2eOrganization[]>({ token, method: 'get', path: '/module/organizations' })
  const personal = orgs.find((org) => org.isPersonal && org.ownerId === userData.id)!
  return { token, userId: userData.id, email: userData.email, personal }
}

async function createProject(args: MultiOrgE2eProjectArgs): Promise<number> {
  return (await call<{ id: number }>({ token: args.token, method: 'post', path: '/module/goals', data: { name: args.name, organizationId: args.organizationId } })).id
}

async function createTask(args: MultiOrgE2eTaskArgs): Promise<number> {
  const { token, ...task } = args
  return (await call<{ id: number }>({ token, method: 'post', path: '/module/tasks', data: task })).id
}

async function storedTask(taskId: number): Promise<MultiOrgE2eTask> {
  return call<MultiOrgE2eTask>({ token: me.token, method: 'get', path: `/module/tasks/${taskId}` })
}

async function signIn(page: Page) {
  await page.goto('/')
  await setEnglishLocale(page)
  await page.reload()
  await page.getByRole('tab', { name: /password/i }).click()
  await page.getByTestId('login-input').fill(CALENDAR_MULTI_USER.login)
  await page.getByTestId('password-input').fill(CALENDAR_MULTI_USER.password)
  await page.getByTestId('sign-in-button').click()
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
}

async function openMainCalendar(args: MultiOrgE2eOpenArgs) {
  await signIn(args.page)
  await args.page.goto(`/${args.slug}`)
  await args.page.getByTestId('main-view-calendar').click()
  await expect(args.page.locator('.tv-calendar')).toBeVisible({ timeout: 10000 })
  // The day cells of the other views fold a crowded day into "+1 more"
  await args.page.getByTestId(`calendar-view-${args.view ?? 'list'}`).click()
}

async function showAllOrganizations(args: MultiOrgE2eToggleArgs) {
  const toggle = args.page.getByTestId('main-calendar-all-organizations').locator('visible=true')
  if (!(await toggle.count())) await args.page.getByTestId('main-calendar-filters-toggle').click()
  if (args.all) await toggle.check()
  else await toggle.uncheck()
}

async function switchOrganization(args: MultiOrgE2eSwitchArgs) {
  await args.page.getByRole('button', { name: args.from, exact: true }).first().click()
  await args.page.getByRole('dialog').getByRole('button', { name: args.to, exact: true }).click()
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox()
  if (!rect) throw new Error('Element is not visible')
  return rect
}

// The hours view scrolls to its start time after rendering: wait until things stop moving
async function settledBox(locator: Locator) {
  let previous = await box(locator)
  await expect.poll(async () => {
    const current = await box(locator)
    const settled = current.y === previous.y
    previous = current
    return settled
  }, { intervals: [200] }).toBe(true)
  return previous
}

async function visibleDates(page: Page) {
  return page.locator('.tv-calendar [role="columnheader"][data-date]')
    .evaluateAll((cells) => cells.map((cell) => (cell as HTMLElement).dataset.date!))
}

const dayHeader = (page: Page, date: string) => page.locator(`.tv-calendar [role="columnheader"][data-date="${date}"]`)

// FullCalendar starts a drag only after the pointer has moved a few pixels with the button held
async function drag(args: MultiOrgE2eDragArgs) {
  const saved = args.page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'PATCH')
  await args.page.mouse.move(args.from.x, args.from.y)
  await args.page.mouse.down()
  await args.page.mouse.move(args.to.x, args.to.y, { steps: 15 })
  await args.page.mouse.up()
  const response = await saved
  expect(response.ok()).toBe(true)
  return JSON.parse(response.request().postData()!)
}

// Opens the task from the calendar and moves it with the dialog of its panel to the only project offered
async function moveFromTaskPanel(args: MultiOrgE2eMoveArgs): Promise<MultiOrgE2eMoveResult> {
  const card = args.page.getByTestId(`calendar-task-${args.taskId}`)
  await expect(card).toBeVisible({ timeout: 10000 })
  await card.click()
  await expect(args.page.getByTestId('add-subtask-button')).toBeVisible({ timeout: 10000 })
  await expect(args.page.getByTestId('task-detail-delete-button')).toBeVisible()
  await args.page.getByTestId('task-detail-move-button').click()

  await args.page.getByTestId('task-move-target').click()
  const options = args.page.getByRole('listbox').getByRole('option')
  await expect(options).toHaveText([clientTargetName])
  await options.first().click()

  const moved = args.page.waitForResponse((response) => response.url().endsWith('/module/tasks/move') && response.request().method() === 'POST')
  await args.page.getByTestId('task-move-submit').click()
  const response = await moved
  expect(response.ok()).toBe(true)
  return (await response.json()).response
}

const calendarFetch = (page: Page) => page.waitForRequest((request) => request.method() === 'GET' && /\/module\/about\/calendar\?/.test(request.url()))

test.describe('Main screen calendar with several organizations', () => {
  // The tests share the organizations and projects made before them and removed after
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(90_000)

  test.beforeAll(async () => {
    api = await pwRequest.newContext()
    me = await accountFor(CALENDAR_MULTI_USER)
    peer = await accountFor(CALENDAR_PEER_USER)

    agency = await call<MultiOrgE2eOrganization>({
      token: me.token,
      method: 'post',
      path: '/module/organizations',
      data: { name: agencyName, slug: `agency-m-${stamp}` },
    })
    homeProjectId = await createProject({ token: me.token, name: homeName, organizationId: me.personal.id })
    clientProjectId = await createProject({ token: me.token, name: clientName, organizationId: agency.id })
    clientTargetProjectId = await createProject({ token: me.token, name: clientTargetName, organizationId: agency.id })
    homeTaskId = await createTask({ token: me.token, goalId: homeProjectId, description: `Home task ${stamp}`, startDate: today, endDate: today })
    clientTaskId = await createTask({ token: me.token, goalId: clientProjectId, description: `Client task ${stamp}`, startDate: today, endDate: today })

    // A project of someone else, shared with a role that may look but not change dates or statuses
    sharedProjectId = await createProject({ token: peer.token, name: sharedName, organizationId: peer.personal.id })
    sharedTaskId = await createTask({ token: peer.token, goalId: sharedProjectId, description: `Shared task ${stamp}`, startDate: today, endDate: today })
    await call({ token: peer.token, method: 'post', path: '/module/collaboration', data: { goalId: sharedProjectId, email: me.email } })
    const role = await call<{ id: number }>({
      token: peer.token,
      method: 'post',
      path: '/module/collaborationroles',
      data: { goalId: sharedProjectId, roleName: `Viewer ${stamp}` },
    })
    const permissions = await call<MultiOrgE2ePermission[]>({ token: peer.token, method: 'get', path: '/module/collaborationroles/all-permissions' })
    for (const name of ['goal_can_watch_content', 'component_can_watch_content', 'task_can_watch_details']) {
      const permissionId = permissions.find((permission) => permission.name === name)!.id
      await call({
        token: peer.token,
        method: 'patch',
        path: '/module/collaborationroles/role-permission',
        data: { goalId: sharedProjectId, roleId: Number(role.id), permissionId },
      })
    }
    // The roles are given to the membership in the project, not to the account
    const members = await call<MultiOrgE2eMember[]>({ token: peer.token, method: 'get', path: `/module/collaboration/${sharedProjectId}` })
    await call({
      token: peer.token,
      method: 'patch',
      path: '/module/collaboration',
      data: { goalId: sharedProjectId, userId: members.find((member) => member.email === me.email)!.id, roles: [Number(role.id)] },
    })
  })

  test.afterAll(async () => {
    for (const goalId of [homeProjectId, clientProjectId, clientTargetProjectId]) {
      await call({ token: me.token, method: 'delete', path: '/module/goals', data: { goalId } }).catch(() => {})
    }
    await call({ token: me.token, method: 'delete', path: `/module/organizations/${agency.id}` }).catch(() => {})
    await call({ token: peer.token, method: 'delete', path: '/module/goals', data: { goalId: sharedProjectId } }).catch(() => {})
    await call({
      token: peer.token,
      method: 'delete',
      path: '/module/organizations/members',
      data: { organizationId: peer.personal.id, email: me.email },
    }).catch(() => {})
    await api.dispose()
  })

  test('without the mode shows the open organization only and follows the organization picked in the sidebar', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug })
    await showAllOrganizations({ page, all: false })
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)
    await expect(page.getByTestId(`calendar-task-${sharedTaskId}`)).toHaveCount(0)

    const fetched = calendarFetch(page)
    await switchOrganization({ page, from: me.personal.name, to: agencyName })
    expect(new URL((await fetched).url()).searchParams.get('organizationId')).toBe(String(agency.id))
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toHaveCount(0)
  })

  test('without the mode a project filter does not outlive a switch of organization in the sidebar', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug })
    await showAllOrganizations({ page, all: false })
    const projectFilter = page.getByTestId('main-calendar-filter-projects').locator('visible=true')
    await projectFilter.click()
    await page.getByRole('listbox').getByRole('option', { name: homeName }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(new RegExp(`projects=${homeProjectId}`))

    await switchOrganization({ page, from: me.personal.name, to: agencyName })

    await expect(page).toHaveURL(new RegExp(`/${agency.slug}`))
    await expect(page).not.toHaveURL(/projects=/)
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('main-calendar-filter-projects').locator('visible=true')).toHaveText('All projects')
  })

  test('with the mode keeps every organization after a switch in the sidebar', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug })
    await showAllOrganizations({ page, all: true })
    for (const taskId of [homeTaskId, clientTaskId, sharedTaskId]) {
      await expect(page.getByTestId(`calendar-task-${taskId}`)).toBeVisible({ timeout: 10000 })
    }

    await switchOrganization({ page, from: me.personal.name, to: agencyName })
    await expect(page).toHaveURL(new RegExp(`/${agency.slug}`))
    await expect(page.getByTestId('main-calendar-all-organizations').locator('visible=true')).toBeChecked()
    for (const taskId of [homeTaskId, clientTaskId, sharedTaskId]) {
      await expect(page.getByTestId(`calendar-task-${taskId}`)).toBeVisible({ timeout: 10000 })
    }

    // The project is named with its organization
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`).getByTestId('calendar-task-project')).toHaveText(`${me.personal.name} · ${homeName}`)
    await expect(page.getByTestId(`calendar-task-${sharedTaskId}`).getByTestId('calendar-task-project')).toHaveText(`${peer.personal.name} · ${sharedName}`)
  })

  test('switches the mode on and off several times, and keeps each state over a reload', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug })
    for (let round = 0; round < 3; round++) {
      let fetched = calendarFetch(page)
      await showAllOrganizations({ page, all: true })
      expect(new URL((await fetched).url()).searchParams.has('organizationId')).toBe(false)
      await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })

      fetched = calendarFetch(page)
      await showAllOrganizations({ page, all: false })
      expect(new URL((await fetched).url()).searchParams.get('organizationId')).toBe(String(me.personal.id))
      await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)
      await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible()
    }

    await page.reload()
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)

    await showAllOrganizations({ page, all: true })
    await page.reload()
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId(`calendar-task-${homeTaskId}`)).toBeVisible()
    await showAllOrganizations({ page, all: false })
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)
  })

  test('moves and stretches a task of another organization in the week view', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug, view: 'week' })
    await showAllOrganizations({ page, all: true })
    const [first, , third] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    const movedId = await createTask({ token: me.token, goalId: clientProjectId, description: `Move me ${stamp}`, startDate: first, endDate: first })
    const stretchedId = await createTask({ token: me.token, goalId: clientProjectId, description: `Stretch me ${stamp}`, startDate: first, endDate: first })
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
    expect((await storedTask(stretchedId)).endDate).toContain(third)
  })

  test('moves a timed task of another organization in the hours view', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug, view: 'hours' })
    await showAllOrganizations({ page, all: true })
    const [day] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    // Times are stored in UTC: 10:00 local on that day
    const startUtc = new Date(`${day}T10:00:00`).toISOString()
    const taskId = await createTask({
      token: me.token,
      goalId: clientProjectId,
      description: `Meeting ${stamp}`,
      startDate: startUtc.slice(0, 10),
      startTime: `${startUtc.slice(11, 16)}:00`,
    })
    await page.reload()

    const card = page.getByTestId(`calendar-task-${taskId}`)
    await expect(card).toBeVisible({ timeout: 10000 })
    const start = await settledBox(card)
    const slotTop = async (time: string) => (await box(page.locator(`.tv-calendar [data-time="${time}"]`).first())).y
    const oneHour = (await slotTop('11:00:00')) - (await slotTop('10:00:00'))

    const patch = await drag({ page, from: { x: start.x + start.width / 2, y: start.y + 4 }, to: { x: start.x + start.width / 2, y: start.y + 4 + oneHour } })
    expect(patch.id).toBe(taskId)
    const savedLocal = new Date(`${patch.startDate}T${patch.startTime.slice(0, 5)}:00Z`)
    expect(savedLocal.getTime()).toBeGreaterThan(new Date(`${day}T10:00:00`).getTime())
    const stored = await storedTask(taskId)
    expect(stored.startTime?.slice(0, 5)).toBe(patch.startTime.slice(0, 5))
  })

  test('opens a task of another organization with its actions and moves it within that organization only', async ({ page }) => {
    const taskId = await createTask({ token: me.token, goalId: clientProjectId, description: `Relocate ${stamp}`, startDate: today, endDate: today })
    await openMainCalendar({ page, slug: me.personal.slug })
    await showAllOrganizations({ page, all: true })
    const result = await moveFromTaskPanel({ page, taskId })

    expect(result.goalId).toBe(clientTargetProjectId)
    expect((await storedTask(result.taskId)).goalId).toBe(clientTargetProjectId)
    await expect(page.getByTestId(`calendar-task-${result.taskId}`).getByTestId('calendar-task-project'))
      .toHaveText(`${agencyName} · ${clientTargetName}`, { timeout: 10000 })
  })

  test('adds a task from a day into a project of another organization', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug, view: 'week' })
    await showAllOrganizations({ page, all: true })
    const [, day] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))

    const header = await box(dayHeader(page, day))
    await page.mouse.click(header.x + header.width / 2, header.y + header.height + 200)
    await expect(page.getByTestId('main-add-task-input')).toBeVisible()

    await page.getByTestId('main-add-task-project').click()
    const listbox = page.getByRole('listbox')
    const entries = (await listbox.locator('[data-slot="label"], [role="option"]').allTextContents()).map((entry) => entry.trim())
    const at = (text: string) => entries.indexOf(text)
    expect(at(me.personal.name)).toBe(0)
    expect(at(agencyName)).toBeGreaterThan(at(homeName))
    expect(at(clientName)).toBeGreaterThan(at(agencyName))
    expect(at(peer.personal.name)).toBeGreaterThan(at(agencyName))
    await listbox.getByRole('option', { name: clientName, exact: true }).click()

    const description = `From the day ${stamp}`
    await page.getByTestId('main-add-task-input').fill(description)
    const created = page.waitForResponse((response) => response.url().endsWith('/module/tasks') && response.request().method() === 'POST')
    await page.getByTestId('main-add-task-submit').click()
    const response = await created
    expect(response.ok()).toBe(true)
    const body = JSON.parse(response.request().postData()!)
    expect(body).toMatchObject({ goalId: clientProjectId, description, endDate: day })

    const taskId = (await response.json()).response.id as number
    const card = page.getByTestId(`calendar-task-${taskId}`)
    await expect(card).toBeVisible({ timeout: 10000 })
    const placed = await box(card)
    expect(placed.x).toBeGreaterThanOrEqual(header.x)
    expect(placed.x).toBeLessThan(header.x + header.width)
  })

  test('does not let a task be moved or completed where the role of the user does not allow it', async ({ page }) => {
    await openMainCalendar({ page, slug: me.personal.slug, view: 'week' })
    await showAllOrganizations({ page, all: true })
    const [first, , third] = (await visibleDates(page)).filter((date) => !isWeekend(parseISO(date)))
    const ownId = await createTask({ token: me.token, goalId: clientProjectId, description: `Movable ${stamp}`, startDate: first, endDate: first })
    await page.reload()

    const shared = page.getByTestId(`calendar-task-${sharedTaskId}`)
    const own = page.getByTestId(`calendar-task-${ownId}`)
    await expect(shared).toBeVisible({ timeout: 10000 })
    await expect(own.getByTestId('calendar-task-complete')).toBeVisible()
    await expect(shared.getByTestId('calendar-task-complete')).toHaveCount(0)

    // Saves go out in order: once the own task is saved, a save of the shared one would have been sent before it
    const patched: number[] = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().endsWith('/module/tasks')) patched.push(JSON.parse(request.postData()!).id)
    })
    const sharedBox = await box(shared)
    const firstDay = await box(dayHeader(page, first))
    await page.mouse.move(sharedBox.x + sharedBox.width / 2, sharedBox.y + sharedBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(firstDay.x + firstDay.width / 2, sharedBox.y + sharedBox.height / 2, { steps: 15 })
    await page.mouse.up()

    const ownBox = await box(own)
    const thirdDay = await box(dayHeader(page, third))
    await drag({ page, from: { x: ownBox.x + ownBox.width / 2, y: ownBox.y + ownBox.height / 2 }, to: { x: thirdDay.x + thirdDay.width / 2, y: ownBox.y + ownBox.height / 2 } })
    expect(patched).not.toContain(sharedTaskId)
    expect((await storedTask(sharedTaskId)).startDate).toContain(today)

    await shared.click()
    await expect(page.getByTestId('task-detail-panel')).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('task-detail-move-button')).toBeVisible()
    await expect(page.getByTestId('task-detail-delete-button')).toHaveCount(0)
  })

  test('works on a phone: filters in their own row, the mode, and the undated drawer with a project of another organization', async ({ page }) => {
    await createTask({ token: me.token, goalId: clientProjectId, description: `Phone undated ${stamp}` })
    await page.setViewportSize({ width: 390, height: 844 })
    await openMainCalendar({ page, slug: me.personal.slug })

    await page.getByTestId('main-calendar-filters-toggle').click()
    const toggle = page.getByTestId('main-calendar-all-organizations').locator('visible=true')
    await expect(toggle).toHaveCount(1)
    await toggle.uncheck()
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toHaveCount(0)
    await toggle.check()
    await expect(page.getByTestId(`calendar-task-${clientTaskId}`)).toBeVisible({ timeout: 10000 })

    await page.getByTestId('calendar-unscheduled-toggle').click()
    const drawer = page.getByRole('dialog')
    await drawer.getByTestId('main-calendar-plan-project').click()
    await page.getByRole('listbox').getByRole('option', { name: clientName, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`planProject=${clientProjectId}`))
    await expect(page.getByRole('dialog').getByText(`Phone undated ${stamp}`)).toBeVisible({ timeout: 10000 })
  })

  test('names the project a task of another organization was moved to, and leads to it', async ({ page }) => {
    const taskId = await createTask({ token: me.token, goalId: clientProjectId, description: `Relocate notice ${stamp}`, startDate: today, endDate: today })
    await openMainCalendar({ page, slug: me.personal.slug })
    await showAllOrganizations({ page, all: true })
    await moveFromTaskPanel({ page, taskId })

    const notice = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Task moved to' })
    await expect(notice).toBeVisible()
    // The notice leaves after a few seconds: read it once, then follow it while it is there
    const noticeText = await notice.textContent()
    await notice.getByRole('button', { name: 'Open' }).click()
    expect.soft(noticeText).toContain(`Task moved to "${clientTargetName}"`)
    await expect(page).toHaveURL(new RegExp(`/${agency.slug}/${clientTargetProjectId}/`))
  })
})
