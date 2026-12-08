import { test, expect } from '@playwright/test'
import {
  setupAndLogin,
  addProject,
  dismissReminder,
  openArchiveInProjectPicker,
  openProjectPicker,
  cleanupProjects,
} from './test-helpers'

test.describe('Projects', () => {
  test.setTimeout(30_000)

  test.beforeEach(async ({ page }) => {
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test('user can add project', async ({ page }) => {
    const projectName = `Test Project ${Date.now()}`
    await addProject(page, projectName)
  })

  test('user can edit project', async ({ page }) => {
    await addProject(page, `Edit Me ${Date.now()}`)
    const newName = `Edited ${Date.now()}`
    await dismissReminder(page)

    await page.getByTestId('project-edit-button').click()
    await page.getByTestId('project-edit-name').fill(newName)
    await page.getByTestId('project-edit-save').click()

    await expect(page.getByTestId('project-select-trigger')).toContainText(newName)
  })

  test('user can delete project', async ({ page }) => {
    const projectName = `Delete Me ${Date.now()}`
    await addProject(page, projectName)

    await page.getByTestId('project-delete-button').click()
    await page.getByTestId('confirm-delete-button').click()

    await expect(page.getByTestId('project-select-trigger')).not.toContainText(projectName)
    await openProjectPicker(page)
    await expect(page.getByTestId(`project-option-${projectName}`)).toHaveCount(0)
  })

  test('user can archive project', async ({ page }) => {
    const projectName = `Archive Me ${Date.now()}`
    await addProject(page, projectName)

    await page.getByTestId('project-archive-button').click()

    await openArchiveInProjectPicker(page)
    await expect(page.getByTestId(`project-archived-option-${projectName}`)).toBeVisible()
    await expect(page.getByTestId(`project-option-${projectName}`)).toHaveCount(0)
  })

  test('user can unarchive project', async ({ page }) => {
    const projectName = `Unarchive Me ${Date.now()}`
    await addProject(page, projectName)
    await page.getByTestId('project-archive-button').click()
    await openArchiveInProjectPicker(page)
    await page.getByTestId(`project-archived-option-${projectName}`).click()

    await page.getByTestId('project-restore-button').click()

    await openProjectPicker(page)
    await expect(page.getByTestId(`project-option-${projectName}`)).toBeVisible()
  })
})
