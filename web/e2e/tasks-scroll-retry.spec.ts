import { test, expect, type Page } from '@playwright/test'
import { setupAndLogin, cleanupProjects, createProjectViaApi, createTaskViaApi } from './test-helpers'
import type { TasksScrollE2eFailure, TasksScrollE2ePageRequests, TasksScrollE2eProject } from './tasks-scroll-retry.spec.types'

const ALL_TASKS_LIST_ID = -1401
const PAGE_SIZE = 30
const SECOND_PAGE_TASKS = 3
// TASKS_LOAD_RETRY_DELAY_MS of the app
const RETRY_PAUSE_MS = 5000
// what the API puts on a refusal by its request limit
const REQUEST_LIMIT_REFUSAL = { 'Retry-After': '1', 'RateLimit-Scope': 'user' }

async function project(page: Page, tasks: number): Promise<TasksScrollE2eProject> {
  const projectId = await createProjectViaApi(page, `Scroll ${Date.now()}`)
  const taskIds: number[] = []
  for (let index = 0; index < tasks; index++) {
    taskIds.push(await createTaskViaApi(page, { goalId: projectId, description: `Scroll task ${index + 1}` }))
  }
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 10000 })
  const orgSlug = new URL(page.url()).pathname.split('/')[1]
  return { url: `/${orgSlug}/${projectId}/${ALL_TASKS_LIST_ID}`, taskIds }
}

// The failure of the second page is set up before the project is opened: a list in a tall window may ask for
// that page right away, before the test gets to scroll
async function openProject(page: Page, created: TasksScrollE2eProject) {
  await page.goto(created.url)
  await expect(page.getByTestId(`task-item-${created.taskIds.at(-1)}`)).toBeVisible({ timeout: 10000 })
}

async function failPageOnce(page: Page, failure: TasksScrollE2eFailure): Promise<TasksScrollE2ePageRequests> {
  let requests = 0
  await page.route(
    (url) => url.pathname === '/module/tasks' && url.searchParams.get('page') === String(failure.pageIndex),
    async (route) => {
      requests++
      if (requests > 1) return route.continue()
      const origin = (await route.request().headerValue('origin')) ?? '*'
      return route.fulfill({
        status: failure.status,
        body: 'failed by the test',
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'Retry-After, RateLimit-Scope',
          ...failure.headers,
        },
      })
    },
  )
  return { count: () => requests }
}

async function scrollToEndOfFirstPage(page: Page, created: TasksScrollE2eProject) {
  await page.getByTestId(`task-item-${created.taskIds[SECOND_PAGE_TASKS]}`).scrollIntoViewIfNeeded()
}

test.describe('Tasks: a page of the list that failed to load', () => {
  test.setTimeout(90_000)

  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test('is not asked for again while the API tells to wait, and loads by itself when the wait is over', async ({ page }) => {
    const created = await project(page, PAGE_SIZE + SECOND_PAGE_TASKS)
    const secondPage = await failPageOnce(page, { pageIndex: 1, status: 429, headers: REQUEST_LIMIT_REFUSAL })
    await openProject(page, created)

    await scrollToEndOfFirstPage(page, created)

    await expect(page.getByTestId('rate-limit-banner')).toBeVisible()
    const refusedAt = Date.now()
    await page.waitForTimeout(500)
    expect(secondPage.count()).toBe(1)

    await expect(page.getByTestId(`task-item-${created.taskIds[0]}`)).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('rate-limit-banner')).toHaveCount(0)
    expect(secondPage.count()).toBe(2)
    // the wait is the one the API named, not the longer pause kept for failures that name none
    expect(Date.now() - refusedAt).toBeLessThan(RETRY_PAUSE_MS - 500)
  })

  test('is asked for again after a pause when the load failed for another reason', async ({ page }) => {
    const created = await project(page, PAGE_SIZE + SECOND_PAGE_TASKS)
    const secondPage = await failPageOnce(page, { pageIndex: 1, status: 500 })
    await openProject(page, created)

    await scrollToEndOfFirstPage(page, created)

    await expect.poll(() => secondPage.count()).toBe(1)
    await page.waitForTimeout(700)
    expect(secondPage.count()).toBe(1)

    await expect(page.getByTestId(`task-item-${created.taskIds[0]}`)).toBeVisible({ timeout: 15000 })
    expect(secondPage.count()).toBe(2)
  })

  test('is not asked for again when the failure cannot pass by itself', async ({ page }) => {
    const created = await project(page, PAGE_SIZE + SECOND_PAGE_TASKS)
    const secondPage = await failPageOnce(page, { pageIndex: 1, status: 403 })
    await openProject(page, created)

    await scrollToEndOfFirstPage(page, created)

    await expect.poll(() => secondPage.count()).toBe(1)
    await page.waitForTimeout(RETRY_PAUSE_MS + 500)
    expect(secondPage.count()).toBe(1)
  })

  test('does not show the request limit banner for a 429 that is not a refusal by the request limit', async ({ page }) => {
    const created = await project(page, PAGE_SIZE + SECOND_PAGE_TASKS)
    const secondPage = await failPageOnce(page, { pageIndex: 1, status: 429, headers: { 'Retry-After': '60' } })
    await openProject(page, created)

    await scrollToEndOfFirstPage(page, created)

    await expect.poll(() => secondPage.count()).toBe(1)
    await page.waitForTimeout(500)
    await expect(page.getByTestId('rate-limit-banner')).toHaveCount(0)
    // such a failure is asked for again after the pause, like any other that may pass
    await expect(page.getByTestId(`task-item-${created.taskIds[0]}`)).toBeVisible({ timeout: 15000 })
  })

  test('loads the first page by itself when it was refused by the request limit, without calling the list empty', async ({ page }) => {
    const created = await project(page, 2)
    const firstPage = await failPageOnce(page, { pageIndex: 0, status: 429, headers: REQUEST_LIMIT_REFUSAL })

    await page.goto(created.url)

    await expect(page.getByTestId('rate-limit-banner')).toBeVisible()
    await expect(page.getByTestId('tasks-loading')).toBeVisible()
    await expect(page.getByTestId('tasks-empty')).toHaveCount(0)
    await expect(page.getByTestId(`task-item-${created.taskIds[0]}`)).toBeVisible({ timeout: 15000 })
    expect(firstPage.count()).toBeGreaterThan(1)
  })

  test('loads the first page by itself after a pause when it failed for another reason', async ({ page }) => {
    const created = await project(page, 2)
    const firstPage = await failPageOnce(page, { pageIndex: 0, status: 500 })

    await page.goto(created.url)

    await expect.poll(() => firstPage.count()).toBe(1)
    await page.waitForTimeout(700)
    expect(firstPage.count()).toBe(1)
    await expect(page.getByTestId('tasks-loading')).toBeVisible()
    await expect(page.getByTestId('tasks-empty')).toHaveCount(0)
    await expect(page.getByTestId(`task-item-${created.taskIds[0]}`)).toBeVisible({ timeout: 15000 })
  })

  test('keeps loading the list that is open when a list left behind answers with a failure afterwards', async ({ page }) => {
    const left = await project(page, 1)
    const opened = await project(page, PAGE_SIZE + SECOND_PAGE_TASKS)
    const leftProjectId = left.url.split('/')[2]
    let answered = false
    await page.route(
      (url) => url.pathname === '/module/tasks' && url.searchParams.get('goalId') === leftProjectId,
      async (route) => {
        const origin = (await route.request().headerValue('origin')) ?? '*'
        await new Promise((resolve) => setTimeout(resolve, 700))
        await route.fulfill({
          status: 403,
          body: 'failed by the test',
          headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' },
        })
        answered = true
      },
    )

    const asked = page.waitForRequest((request) => new URL(request.url()).searchParams.get('goalId') === leftProjectId)
    await page.goto(left.url)
    await asked
    await page.evaluate((url) => {
      const app = document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (to: string) => void } } } } }
      app.__vue_app__.config.globalProperties.$router.push(url)
    }, opened.url)
    await expect(page.getByTestId(`task-item-${opened.taskIds.at(-1)}`)).toBeVisible({ timeout: 10000 })
    await expect.poll(() => answered, { timeout: 10000 }).toBe(true)

    await scrollToEndOfFirstPage(page, opened)

    await expect(page.getByTestId(`task-item-${opened.taskIds[0]}`)).toBeVisible({ timeout: 10000 })
  })
})
