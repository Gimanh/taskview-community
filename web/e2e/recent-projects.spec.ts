import { test, expect, type Page } from '@playwright/test'
import { setupAndLogin, cleanupProjects, createProjectViaApi } from './test-helpers'
import type { RecentProjectsE2eProjects } from './recent-projects.spec.types'

// Opening a project puts it on top of the recently used ones; the request has to land before the order is read
async function openProject(page: Page, projectId: number) {
  await page.waitForURL((url) => url.pathname !== '/', { timeout: 10000 })
  const orgSlug = new URL(page.url()).pathname.split('/')[1]
  const marked = page.waitForResponse((response) =>
    response.url().includes('/recent-projects') && response.request().method() === 'POST')
  await page.goto(`/${orgSlug}/${projectId}/calendar`)
  await marked
  await expect(page.getByTestId('calendar-title')).toBeVisible({ timeout: 10000 })
}

async function addTaskProjectLabels(page: Page): Promise<string[]> {
  await page.keyboard.press('c')
  await page.getByTestId('main-add-task-project').click()
  const options = page.getByRole('option')
  await expect(options.first()).toBeVisible()
  const labels = (await options.allTextContents()).map((label) => label.trim())
  await page.keyboard.press('Escape')
  await expect(options.first()).toBeHidden()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('main-add-task-input')).toBeHidden()
  return labels
}

async function createProjects(page: Page): Promise<RecentProjectsE2eProjects> {
  const stamp = Date.now()
  const first = { name: `Recent first ${stamp}`, id: 0 }
  const second = { name: `Recent second ${stamp}`, id: 0 }
  first.id = await createProjectViaApi(page, first.name)
  second.id = await createProjectViaApi(page, second.name)
  return { first, second }
}

test.describe('Recently used projects', () => {
  test.setTimeout(60_000)

  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test('the add task dialog lists projects by recent use, after the Inbox', async ({ page }) => {
    const { first, second } = await createProjects(page)

    await openProject(page, first.id)
    await openProject(page, second.id)

    // Other specs of the same user open their own projects meanwhile, so only the relative order is stable
    const afterSecond = await addTaskProjectLabels(page)
    expect(afterSecond.indexOf(first.name)).toBeGreaterThan(-1)
    expect(afterSecond.indexOf('Inbox')).toBeLessThan(afterSecond.indexOf(second.name))
    expect(afterSecond.indexOf(second.name)).toBeLessThan(afterSecond.indexOf(first.name))

    await openProject(page, first.id)

    const afterFirst = await addTaskProjectLabels(page)
    expect(afterFirst.indexOf(second.name)).toBeGreaterThan(-1)
    expect(afterFirst.indexOf('Inbox')).toBeLessThan(afterFirst.indexOf(first.name))
    expect(afterFirst.indexOf(first.name)).toBeLessThan(afterFirst.indexOf(second.name))
  })
})
