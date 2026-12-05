import { test, expect, type Page } from '@playwright/test'
import { format } from 'date-fns'
import { setupAndLogin, cleanupProjects, createProjectViaApi, createTaskViaApi, dismissReminder, getTaskViaApi } from './test-helpers'
import type { TaskBulkE2eProject } from './task-bulk.spec.types'

const ALL_TASKS_LIST_ID = -1401

async function projectWithTasks(page: Page, count: number): Promise<TaskBulkE2eProject> {
  const projectId = await createProjectViaApi(page, `Bulk ${Date.now()}`)
  const taskIds: number[] = []
  for (let index = 0; index < count; index++) {
    taskIds.push(await createTaskViaApi(page, { goalId: projectId, description: `Bulk task ${index + 1}` }))
  }
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 10000 })
  const orgSlug = new URL(page.url()).pathname.split('/')[1]
  await page.goto(`/${orgSlug}/${projectId}/${ALL_TASKS_LIST_ID}`)
  await expect(page.getByTestId(`task-item-${taskIds[0]}`)).toBeVisible({ timeout: 10000 })
  return { projectId, taskIds }
}

async function selectTasks(page: Page, taskIds: number[]) {
  await page.getByTestId('tasks-bulk-toggle').click()
  for (const taskId of taskIds) await page.getByTestId(`task-item-${taskId}`).click()
  await expect(page.getByTestId('task-bulk-count')).toContainText(String(taskIds.length))
}

test.describe('Tasks: bulk operations', () => {
  test.setTimeout(60_000)

  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test('a click selects a task instead of opening it, and leaving the mode clears the selection', async ({ page }) => {
    const { taskIds } = await projectWithTasks(page, 2)

    await page.getByTestId('tasks-bulk-toggle').click()
    await expect(page.getByTestId('task-bulk-deadline')).toHaveCount(0)

    await page.getByTestId(`task-item-${taskIds[0]}`).click()
    await expect(page.getByTestId(`task-item-${taskIds[0]}`)).toHaveAttribute('data-selected', 'true')
    await expect(page.getByTestId('add-subtask-button')).toHaveCount(0)
    await expect(page.getByTestId('task-bulk-deadline')).toBeVisible()

    await page.getByTestId(`task-item-${taskIds[0]}`).click()
    await expect(page.getByTestId(`task-item-${taskIds[0]}`)).toHaveAttribute('data-selected', 'false')

    await page.getByTestId(`task-item-${taskIds[1]}`).click()
    await page.getByTestId('task-bulk-exit').click()
    await expect(page.getByTestId('task-bulk-bar')).toHaveCount(0)

    await page.getByTestId('tasks-bulk-toggle').click()
    await expect(page.getByTestId('task-bulk-count')).toContainText('0')
  })

  test('sets the priority of the selected tasks only', async ({ page }) => {
    const { taskIds } = await projectWithTasks(page, 3)
    const [first, second, untouched] = taskIds

    await selectTasks(page, [first, second])
    await page.getByTestId('task-bulk-priority').click()
    await page.getByRole('menuitem', { name: 'High' }).click()

    await expect(page.getByText('Tasks updated: 2').first()).toBeVisible()
    expect((await getTaskViaApi(page, first))?.priorityId).toBe(3)
    expect((await getTaskViaApi(page, second))?.priorityId).toBe(3)
    expect((await getTaskViaApi(page, untouched))?.priorityId).not.toBe(3)
  })

  test('sends a chunk again after the wait when the request limit refused it, and does not count it as failed', async ({ page }) => {
    const { taskIds } = await projectWithTasks(page, 2)
    let sent = 0
    await page.route(
      (url) => url.pathname === '/module/tasks/bulk',
      async (route) => {
        if (route.request().method() !== 'POST' || ++sent > 1) return route.fallback()
        const origin = (await route.request().headerValue('origin')) ?? '*'
        await route.fulfill({
          status: 429,
          body: 'Too many requests',
          headers: {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Expose-Headers': 'Retry-After, RateLimit-Scope',
            'Retry-After': '1',
            'RateLimit-Scope': 'user',
          },
        })
      },
    )

    await selectTasks(page, taskIds)
    await page.getByTestId('task-bulk-priority').click()
    await page.getByRole('menuitem', { name: 'High' }).click()

    await expect(page.getByText('Tasks updated: 2').first()).toBeVisible()
    expect(sent).toBe(2)
    expect((await getTaskViaApi(page, taskIds[0]))?.priorityId).toBe(3)
    expect((await getTaskViaApi(page, taskIds[1]))?.priorityId).toBe(3)
  })

  test('sets one deadline on the selected tasks and removes it again', async ({ page }) => {
    const { taskIds } = await projectWithTasks(page, 2)
    const today = format(new Date(), 'yyyy-MM-dd')

    await dismissReminder(page)
    await selectTasks(page, taskIds)
    await page.getByTestId('task-bulk-deadline').click()
    await page.locator('[data-today]').first().click()
    await page.getByTestId('task-bulk-deadline-apply').click()

    await expect(page.getByText('Tasks updated: 2').first()).toBeVisible()
    for (const taskId of taskIds) expect((await getTaskViaApi(page, taskId))?.endDate).toBe(today)

    await page.getByTestId('task-bulk-deadline').click()
    await page.getByTestId('task-bulk-deadline-clear').click()

    await expect.poll(async () => (await getTaskViaApi(page, taskIds[0]))?.endDate).toBeNull()
    expect((await getTaskViaApi(page, taskIds[1]))?.endDate).toBeNull()
  })

  test('deletes the selected tasks after a confirmation', async ({ page }) => {
    const { taskIds } = await projectWithTasks(page, 2)
    const [removed, kept] = taskIds

    await selectTasks(page, [removed])
    await page.getByTestId('task-bulk-delete').click()
    await page.getByTestId('task-bulk-delete-confirm').click()

    await expect(page.getByText('Tasks deleted: 1').first()).toBeVisible()
    await expect(page.getByTestId(`task-item-${removed}`)).toHaveCount(0)
    await expect(page.getByTestId(`task-item-${kept}`)).toBeVisible()
    expect(await getTaskViaApi(page, removed)).toBeNull()
    await expect(page.getByTestId('task-bulk-count')).toContainText('0')
  })
})
