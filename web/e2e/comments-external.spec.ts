import { test, expect, type Page, type Route } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_API_URL } from './e2e-env'
import { INBOX_COLLEAGUE } from './fixtures/auth'
import { cleanupProjects, createProjectViaApi, createTaskViaApi, setupAndLogin } from './test-helpers'
import type {
  CommentSyncStateArgs,
  LinkedTask,
  LinkedTaskArgs,
  OpenTaskArgs,
  RouteCounter,
  SeedImportedArgs,
  SeedIntegrationArgs,
  SeedMappingArgs,
  SeedSentArgs,
  SignInArgs,
  StubExternalArgs,
} from './comments-external.spec.types'

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url))
const COMPOSE_FILE = path.join(E2E_DIR, 'docker-compose.yml')
const STAMP = Date.now()
let seq = 0

function psql(sql: string): string {
  return execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'exec', '-T', 'db', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'tvdbuser', '-d', 'taskviewdb', '-q', '-At', '-c', sql], {
    encoding: 'utf8',
  }).trim()
}

const lit = (value: string | number | boolean | null | undefined): string => {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return `'${value.replace(/'/g, '\'\'')}'`
}

function encryptionKey(): string {
  const env = readFileSync(path.join(E2E_DIR, '.env.taskview'), 'utf8')
  const line = env.split('\n').find((entry) => entry.startsWith('ENCRYPTION_KEY='))
  if (!line) throw new Error('ENCRYPTION_KEY is missing from .env.taskview')
  return line.slice('ENCRYPTION_KEY='.length).trim()
}

// Same format as api/src/utils/crypto.ts: iv:tag:data in hex, aes-256-gcm
function encrypt(text: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(encryptionKey(), 'hex'), iv, { authTagLength: 16 })
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`
}

function seedIntegration(args: SeedIntegrationArgs): number {
  return Number(psql(`INSERT INTO tasks.integrations
      (provider, project_id, repo_full_name, repo_external_id, is_active, auth_type, installation_id, webhook_secret_encrypted,
       comments_outbound_enabled, comments_outbound_default_on, repo_visibility, comment_events)
    VALUES (${lit(args.provider)}, ${args.goalId}, ${lit(args.repo)}, ${lit(args.provider === 'gitlab' ? String(900000 + seq) : null)}, ${lit(args.isActive ?? true)},
      ${lit(args.authType ?? 'oauth')}, ${lit(args.authType === 'github_app' ? `9${STAMP % 100000}${seq}` : null)}, ${lit(args.secret ? encrypt(args.secret) : null)},
      ${lit(args.sendComments ?? false)}, ${lit(args.defaultOn ?? false)}, ${lit(args.visibility ?? null)}, ${lit(args.commentEvents ?? null)})
    RETURNING id`))
}

function seedMapping(args: SeedMappingArgs): void {
  psql(`INSERT INTO tasks.integration_task_map (integration_id, task_id, issue_number, issue_state, comments_synced_at)
    VALUES (${args.integrationId}, ${args.taskId}, ${args.issueNumber}, 'open', now())`)
}

function seedImported(args: SeedImportedArgs): number {
  const deleted = args.deleted ?? false
  return Number(psql(`INSERT INTO tv_comments.comments
      (task_id, parent_id, body, body_text, created_at, deleted_at, origin, provider, provider_comment_id, provider_truncated, external_login, external_avatar_url, external_url)
    VALUES (${args.taskId}, ${lit(args.parentId ?? null)}, ${lit(deleted ? '' : args.body)}, ${lit(deleted ? '' : args.body.replace(/<[^>]+>/g, ' '))},
      ${args.createdAt ? `${lit(args.createdAt)}::timestamp` : 'now()'}, ${deleted ? 'now()' : 'NULL'}, 'provider', ${lit(args.provider)}, ${lit(args.providerCommentId)},
      ${lit(args.truncated ?? false)}, ${lit(deleted ? '' : args.login)}, ${lit(deleted ? null : (args.avatarUrl ?? null))}, ${lit(deleted ? null : (args.url ?? null))})
    RETURNING id`))
}

function seedSent(args: SeedSentArgs): number {
  return Number(psql(`INSERT INTO tv_comments.comments
      (task_id, author_id, body, body_text, origin, provider, provider_comment_id, external_url, outbound_status, outbound_error, outbound_integration_id, outbound_queued_at)
    VALUES (${args.taskId}, ${args.authorId}, ${lit(args.body ?? '<p>sent from TaskView</p>')}, 'sent from TaskView', 'taskview', ${lit(args.provider)},
      ${lit(args.providerCommentId ?? null)}, ${lit(args.url ?? null)}, ${lit(args.status)}, ${lit(args.error ?? null)}, ${args.integrationId},
      now() - make_interval(mins => ${args.queuedMinutesAgo ?? 0}))
    RETURNING id`))
}

function setCommentSyncState(args: CommentSyncStateArgs): void {
  psql(`UPDATE tasks.integrations SET comments_sync_state = ${lit(args.state)} WHERE id = ${args.integrationId}`)
}

const userIdOf = (login: string) => Number(psql(`SELECT id FROM tv_auth.users WHERE login = ${lit(login)}`))
const emailOf = (login: string) => psql(`SELECT email FROM tv_auth.users WHERE login = ${lit(login)}`)

async function linkedTask(args: LinkedTaskArgs): Promise<LinkedTask> {
  const n = ++seq
  const goalId = await createProjectViaApi(args.page, `Comments external ${STAMP}-${n}`)
  const taskId = await createTaskViaApi(args.page, { goalId, description: `Linked issue task ${n}` })
  const repo = `e2e-comments/repo-${STAMP}-${n}`
  const integrationId = seedIntegration({
    provider: args.provider, goalId, repo, secret: args.secret, sendComments: args.sendComments, defaultOn: args.defaultOn, visibility: args.visibility,
  })
  seedMapping({ integrationId, taskId, issueNumber: 1 })
  return { goalId, taskId, integrationId, repo }
}

async function openTask(args: OpenTaskArgs) {
  const orgSlug = new URL(args.page.url()).pathname.split('/')[1]
  await args.page.goto(`/${orgSlug}/${args.goalId}/-1401`)
  const thread = args.page.waitForResponse((response) => new URL(response.url()).pathname === `/module/comments/task/${args.taskId}` && response.request().method() === 'GET', { timeout: 30000 })
  await args.page.getByTestId(`task-item-${args.taskId}`).click({ timeout: 20000 })
  await expect(args.page.getByTestId('task-comments')).toBeVisible({ timeout: 15000 })
  await thread
}

async function stubExternal(args: StubExternalArgs) {
  await args.page.route(`**/module/comments/task/${args.taskId}/external`, (route) => route.fulfill({ json: { response: args.body } }))
}

const externalInfo = (provider: 'github' | 'gitlab' | 'gitea', sending: Record<string, unknown> = {}) => ({
  provider, issueUrl: `https://${provider}.com/o/r/issues/1`, syncedAt: new Date().toISOString(), canSync: true, reconcile: 'throttled',
  sending: { enabled: false, defaultOn: false, repoPublic: true, canPost: false, postAs: 'user', ...sending },
})

const composer = (page: Page) => page.getByTestId('task-comments').locator('[contenteditable="true"]').last()
const commentById = (page: Page, text: string) => page.getByTestId('comment-bubble').filter({ hasText: text })

async function signIn(args: SignInArgs) {
  await args.page.goto('/')
  await args.page.evaluate(() => localStorage.setItem('store_task_view.task_view.locale', 'en'))
  await args.page.reload()
  await args.page.getByRole('tab', { name: /password/i }).click()
  await args.page.getByTestId('login-input').fill(args.login)
  await args.page.getByTestId('password-input').fill(args.password)
  await args.page.getByTestId('sign-in-button').click()
  await args.page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
}

const REMINDER_TEXT = /initial sign-in credentials|начальные данные для входа/
const reminderToast = (page: Page) => page.getByRole('region', { name: /Notifications|Уведомления/ }).locator('li').filter({ hasText: REMINDER_TEXT })

function counter(): RouteCounter {
  return { count: 0, bodies: [] }
}

test.describe('Comments synced with a linked issue', () => {
  test.setTimeout(60_000)

  test.beforeEach(async ({ page }) => {
    await page.addLocatorHandler(reminderToast(page), async (toast) => {
      await toast.getByRole('button').last().click()
    })
    await setupAndLogin(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await cleanupProjects(page)
    await page.close()
  })

  test.describe('imported comments', () => {
    test('T-340 shows the provider author, badge link and time like other comments', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({
        taskId: linked.taskId, provider: 'github', providerCommentId: '1001', login: 'octocat', body: '<p>from github</p>',
        url: 'https://github.com/o/r/issues/1#issuecomment-1001', avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4', createdAt: '2025-03-04 10:00:00',
      })
      seedImported({ taskId: linked.taskId, provider: 'gitlab', providerCommentId: '1002', login: 'tanuki', body: '<p>from gitlab</p>', url: 'https://gitlab.com/o/r/-/issues/1#note_1002' })
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
      await page.route('https://avatars.githubusercontent.com/**', (route) => route.fulfill({ contentType: 'image/png', body: pixel }))
      await openTask({ page, ...linked })

      const github = commentById(page, 'from github')
      await expect(github.getByTestId('comment-author-login')).toHaveText('octocat')
      await expect(github.getByTestId('comment-author-login')).not.toContainText('@')
      const badge = github.getByTestId('comment-external-badge')
      await expect(badge).toContainText('GitHub')
      await expect(badge).toHaveAttribute('href', 'https://github.com/o/r/issues/1#issuecomment-1001')
      await expect(badge).toHaveAttribute('target', '_blank')
      await expect(badge).toHaveAttribute('rel', /noopener noreferrer/)
      const avatar = page.getByTestId('comment').filter({ hasText: 'from github' }).locator('img').first()
      await expect(avatar).toHaveAttribute('src', 'https://avatars.githubusercontent.com/u/583231?v=4')
      await expect(avatar).toHaveAttribute('referrerpolicy', 'no-referrer')
      await expect(commentById(page, 'from gitlab').getByTestId('comment-external-badge')).toContainText('GitLab')
      await expect(page.getByText('Deleted user')).toHaveCount(0)
    })

    test('T-342 offers pin, decision and create task, never edit or delete, with the read-only label', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1003', login: 'octocat', body: '<p>read only here</p>' })
      await openTask({ page, ...linked })
      await composer(page).fill('native comment')
      await page.getByTestId('comment-submit').click()
      await expect(commentById(page, 'native comment')).toBeVisible()

      await commentById(page, 'read only here').getByTestId('comment-menu').click()
      await expect(page.getByTestId('comment-readonly-label')).toHaveText('Synced from GitHub. Edit or delete it there.')
      await expect(page.getByRole('menuitem', { name: /pin/i })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: /decision/i })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: /create task/i })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: /^edit/i })).toHaveCount(0)
      await expect(page.getByRole('menuitem', { name: /^delete/i })).toHaveCount(0)
      await page.keyboard.press('Escape')

      await commentById(page, 'native comment').getByTestId('comment-menu').click()
      await expect(page.getByRole('menuitem', { name: /^edit/i })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: /^delete/i })).toBeVisible()
    })

    test('T-343 tells where a reply to an imported comment goes', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1004', login: 'octocat', body: '<p>reply target</p>' })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('github') })
      await openTask({ page, ...linked })
      await commentById(page, 'reply target').getByTestId('comment-reply').click()
      await expect(page.getByTestId('comment-composer-reply-hint')).toHaveText('Your reply stays in TaskView and is not posted to GitHub.')
      await composer(page).fill('nested reply')
      await page.getByTestId('comment-submit').click()
      await expect(page.getByTestId('comment-reply-item').filter({ hasText: 'nested reply' })).toBeVisible()
    })

    test('T-343 says the reply is posted too when sending is on and the switch is on', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github', sendComments: true })
      seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1005', login: 'octocat', body: '<p>reply target 2</p>' })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('github', { enabled: true, canPost: true, defaultOn: false }) })
      await openTask({ page, ...linked })
      await commentById(page, 'reply target 2').getByTestId('comment-reply').click()
      await expect(page.getByTestId('comment-composer-reply-hint')).toHaveText('Your reply stays in TaskView and is not posted to GitHub.')
      await page.getByTestId('comment-outbound-switch').click()
      await expect(page.getByTestId('comment-composer-reply-hint')).toHaveText('Your reply will also be posted to GitHub.')
      await page.getByTestId('comment-outbound-switch').click()
      await expect(page.getByTestId('comment-composer-reply-hint')).toHaveText('Your reply stays in TaskView and is not posted to GitHub.')
    })

    test('T-344 keeps the draft when the parent was deleted on the provider meanwhile', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      const parentId = seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1006', login: 'octocat', body: '<p>soon gone</p>' })
      await openTask({ page, ...linked })
      await commentById(page, 'soon gone').getByTestId('comment-reply').click()
      await composer(page).fill('my draft reply')
      psql(`UPDATE tv_comments.comments SET deleted_at = now(), body = '', body_text = '', external_login = '', external_url = NULL WHERE id = ${parentId}`)
      await page.getByTestId('comment-submit').click()
      await expect(page.getByText('The comment you replied to was deleted on GitHub', { exact: true })).toBeVisible()
      await expect(composer(page)).toContainText('my draft reply')
    })

    test('T-346 shows a deleted imported comment with replies as a placeholder', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      const rootId = seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1007', login: 'octocat', body: '<p>x</p>', deleted: true })
      psql(`INSERT INTO tv_comments.comments (task_id, author_id, parent_id, body, body_text) VALUES (${linked.taskId}, ${userIdOf('user')}, ${rootId}, '<p>kept reply</p>', 'kept reply')`)
      await openTask({ page, ...linked })
      const deleted = page.getByTestId('comment-deleted')
      await expect(deleted).toHaveText('Comment deleted on GitHub')
      await expect(page.getByTestId('comment-external-badge')).toHaveCount(0)
      await expect(page.getByText('kept reply')).toBeVisible()
    })

    test('T-347 ends a cut comment with a continuation link in the viewer language', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1008', login: 'octocat', body: '<p>long start</p>', truncated: true, url: 'https://github.com/o/r/issues/1#issuecomment-1008' })
      await openTask({ page, ...linked })
      const link = page.getByTestId('comment-continued-link')
      await expect(link).toHaveText('…continued on GitHub')
      await expect(link).toHaveAttribute('href', 'https://github.com/o/r/issues/1#issuecomment-1008')

      await page.evaluate(() => localStorage.setItem('store_task_view.task_view.locale', 'ru'))
      await openTask({ page, ...linked })
      await expect(page.getByTestId('comment-continued-link')).toHaveText('…продолжение в GitHub')
    })

    test('T-348/T-349 renders formatting and keeps hostile markup inert', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({
        taskId: linked.taskId, provider: 'github', providerCommentId: '1009', login: '<img src=x onerror=window.__xss=1>',
        body: '<h2>Heading two</h2><table><thead><tr><th>h</th></tr></thead><tbody><tr><td>cell</td></tr></tbody></table><pre><code>code()</code></pre><blockquote><p>quoted</p></blockquote><ul><li><p>item</p></li></ul>',
      })
      seedImported({ taskId: linked.taskId, provider: 'github', providerCommentId: '1010', login: 'l'.repeat(120), body: '<p>long login</p>' })
      await openTask({ page, ...linked })
      const rich = commentById(page, 'Heading two')
      for (const selector of ['h2', 'table', 'pre', 'blockquote', 'ul']) await expect(rich.getByTestId('comment-body').locator(selector)).toHaveCount(1)
      const hostileLogin = rich.getByTestId('comment-author-login')
      await expect(hostileLogin).toHaveText('<img src=x onerror=window.__xss=1>')
      await expect(hostileLogin.locator('img')).toHaveCount(0)
      expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
      await expect(page.locator('script:not([src])').filter({ hasText: '__xss' })).toHaveCount(0)
      await expect(commentById(page, 'long login').getByTestId('comment-author-login')).toHaveAttribute('title', 'l'.repeat(120))
    })

    test('T-350 fits a phone screen', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const linked = await linkedTask({ page, provider: 'github' })
      seedImported({
        taskId: linked.taskId, provider: 'github', providerCommentId: '1011', login: 'x'.repeat(120), url: 'https://github.com/o/r/issues/1#issuecomment-1011',
        body: `<pre><code>${'c'.repeat(300)}</code></pre><p><a href="https://x.test/${'p'.repeat(400)}">https://x.test/${'p'.repeat(400)}</a></p><table><thead><tr><th>Status</th><th>Owner</th><th>A</th></tr></thead><tbody><tr>${'<td>wide cell content</td>'.repeat(12)}</tr></tbody></table>`,
      })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('github') })
      await openTask({ page, ...linked })
      await expect(page.getByTestId('comment-external-badge')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect((await page.getByTestId('comment-external-badge').boundingBox())!.height).toBeGreaterThanOrEqual(32)

      await expect(page.getByTestId('comments-external-sync-button')).toBeVisible()
      const heading = page.getByTestId('task-comments').getByRole('heading').first()
      const lineHeight = await heading.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))
      expect((await heading.boundingBox())!.height).toBeLessThan(lineHeight * 1.5)
      const body = page.getByTestId('comment-body')
      for (const cell of [body.locator('th').first(), body.locator('td').first()]) {
        expect((await cell.boundingBox())!.width).toBeGreaterThanOrEqual(96)
      }
      const shortHeader = body.locator('th').nth(2)
      const fontSize = await shortHeader.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
      expect((await shortHeader.boundingBox())!.height).toBeLessThan(fontSize * 3)
    })

    test('T-352 a signed Gitea webhook brings a comment that shows after a reload', async ({ page }) => {
      const secret = `e2e-secret-${STAMP}`
      const linked = await linkedTask({ page, provider: 'gitea', secret })
      const body = {
        action: 'created', repository: { full_name: linked.repo }, is_pull: false,
        issue: { number: 1, title: 'Issue 1', pull_request: null },
        comment: { id: 4242, body: 'hello **from gitea**', user: { login: 'giteauser', avatar_url: null }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:00:00Z' },
      }
      const raw = JSON.stringify(body)
      const response = await page.request.post(`${E2E_API_URL}/module/integrations/webhook/gitea`, {
        data: raw,
        headers: { 'Content-Type': 'application/json', 'X-Gitea-Event': 'issue_comment', 'X-Gitea-Signature': createHmac('sha256', secret).update(raw).digest('hex') },
      })
      expect(response.status()).toBe(200)
      await openTask({ page, ...linked })
      await expect(commentById(page, 'from gitea').getByTestId('comment-author-login')).toHaveText('giteauser')
    })
  })

  test.describe('sending to the provider', () => {
    test('T-357 shows no switch while sending is off', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea' })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea') })
      await openTask({ page, ...linked })
      await expect(composer(page)).toBeVisible()
      await expect(page.getByTestId('comment-outbound-switch')).toHaveCount(0)
      await expect(page.getByTestId('comment-outbound-postas')).toHaveCount(0)
    })

    test('T-358/T-359 offers the switch, names the author and warns about a public repository', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea', { enabled: true, canPost: true, repoPublic: true, postAs: 'user' }) })
      await openTask({ page, ...linked })
      const toggle = page.getByTestId('comment-outbound-switch')
      await expect(toggle).toHaveAccessibleName('Also post to Gitea')
      await expect(toggle).toHaveAttribute('aria-checked', 'false')
      await expect(page.getByTestId('comment-outbound-public-warning')).toHaveCount(0)
      await toggle.click()
      await expect(page.getByTestId('comment-outbound-public-warning')).toHaveText('This repository is public: anyone will see this comment.')
      await expect(page.getByTestId('comment-outbound-postas')).toContainText('Posted as user via TaskView')
      await expect(page.getByTestId('comment-outbound-postas').getByRole('link')).toBeVisible()
    })

    test('T-358 starts the switch on when the integration says so and hides an e-mail-like name', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true, defaultOn: true })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea', { enabled: true, canPost: true, defaultOn: true, repoPublic: false, postAs: 'A TaskView user' }) })
      await openTask({ page, ...linked })
      await expect(page.getByTestId('comment-outbound-switch')).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('comment-outbound-postas')).toContainText('Posted as A TaskView user via TaskView')
      await expect(page.getByTestId('comment-outbound-public-warning')).toHaveCount(0)
    })

    test('T-361 sends the flag only when the switch is on and resets it after sending', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea', { enabled: true, canPost: true }) })
      const creates = counter()
      await page.route(`**/module/comments/task/${linked.taskId}`, async (route: Route) => {
        if (route.request().method() !== 'POST') return route.continue()
        const body = route.request().postDataJSON() as Record<string, unknown>
        creates.count++
        creates.bodies.push(body)
        const { postExternal: _postExternal, ...plain } = body
        await route.continue({ postData: JSON.stringify(plain) })
      })
      await openTask({ page, ...linked })

      await page.getByTestId('comment-outbound-switch').click()
      await composer(page).fill('posted one')
      await page.getByTestId('comment-submit').click()
      await expect(commentById(page, 'posted one')).toBeVisible()
      await expect(page.getByTestId('comment-outbound-switch')).toHaveAttribute('aria-checked', 'false')
      await composer(page).fill('local one')
      await page.getByTestId('comment-submit').click()
      await expect(commentById(page, 'local one')).toBeVisible()

      expect(creates.count).toBe(2)
      expect(creates.bodies[0]).toMatchObject({ postExternal: true })
      expect((creates.bodies[1] as { postExternal?: boolean }).postExternal ?? false).toBe(false)
    })

    test('T-362 shows the delivery state of each sent comment and Retry only to its author', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      const me = userIdOf('user')
      const colleague = userIdOf(INBOX_COLLEAGUE.login)
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'pending', body: '<p>state pending</p>' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'posted', body: '<p>state posted</p>', providerCommentId: '71', url: 'https://gitea.com/o/r/issues/1#issuecomment-71' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'failed', error: 'provider_error', body: '<p>state failed mine</p>' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: colleague, provider: 'gitea', status: 'failed', error: 'provider_error', body: '<p>state failed theirs</p>' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'deleted_remote', body: '<p>state remote</p>', providerCommentId: '72', url: 'https://gitea.com/o/r/issues/1#issuecomment-72' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'pending', body: '<p>state stalled</p>', queuedMinutesAgo: 31 })
      await openTask({ page, ...linked })

      const status = (text: string) => commentById(page, text).getByTestId('comment-outbound-status')
      await expect(status('state pending')).toHaveText('Posting to Gitea…')
      await expect(status('state posted')).toContainText('Posted to Gitea')
      await expect(status('state posted').getByRole('link')).toHaveAttribute('href', 'https://gitea.com/o/r/issues/1#issuecomment-71')
      await expect(status('state failed mine')).toContainText('Not posted to Gitea')
      await expect(commentById(page, 'state failed mine').getByTestId('comment-outbound-error')).toHaveText('Gitea returned an error.')
      await expect(commentById(page, 'state failed mine').getByTestId('comment-outbound-retry')).toBeVisible()
      await expect(commentById(page, 'state failed theirs').getByTestId('comment-outbound-retry')).toHaveCount(0)
      await expect(status('state remote')).toContainText('Deleted on Gitea')
      await expect(status('state stalled')).toContainText('Not posted to Gitea')
      await expect(commentById(page, 'state stalled').getByTestId('comment-outbound-retry')).toBeVisible()
    })

    test('T-363 retries: success shows posting, an error shows a toast', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      const me = userIdOf('user')
      const okId = seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'failed', error: 'provider_error', body: '<p>retry ok</p>' })
      const badId = seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'failed', error: 'provider_error', body: '<p>retry bad</p>' })
      await page.route(`**/module/comments/${okId}/external/retry`, (route) => route.fulfill({
        json: { response: { id: okId, taskId: linked.taskId, parentId: null, author: { id: me, name: 'user' }, external: null, outbound: { provider: 'gitea', status: 'sending', url: null, error: null, deleteFollows: false }, body: '<p>retry ok</p>', createdAt: new Date().toISOString(), editedAt: null, deleted: false, pinnedAt: null, decidedAt: null, files: [], replies: [] } },
      }))
      await page.route(`**/module/comments/${badId}/external/retry`, (route) => route.fulfill({ status: 409, body: 'nope' }))
      await openTask({ page, ...linked })

      await commentById(page, 'retry ok').getByTestId('comment-outbound-retry').click()
      await expect(commentById(page, 'retry ok').getByTestId('comment-outbound-status')).toHaveText('Posting to Gitea…')
      await commentById(page, 'retry bad').getByTestId('comment-outbound-retry').click()
      await expect(page.getByText('Could not retry posting', { exact: true })).toBeVisible()
    })

    test('T-364 warns in the delete dialog that a posted comment goes from the provider too', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      const me = userIdOf('user')
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'posted', body: '<p>posted to delete</p>', providerCommentId: '73', url: 'https://gitea.com/o/r/issues/1#issuecomment-73' })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'pending', body: '<p>pending to delete</p>' })
      await page.route(new RegExp(`/module/comments/task/${linked.taskId}(\\?.*)?$`), async (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        const response = await route.fetch()
        const json = await response.json()
        for (const item of json.response.items) {
          if (item.outbound && item.body.includes('posted to delete')) item.outbound.deleteFollows = true
        }
        await route.fulfill({ response, json })
      })
      await openTask({ page, ...linked })

      await commentById(page, 'posted to delete').getByTestId('comment-menu').click()
      await page.getByRole('menuitem', { name: /^delete/i }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByTestId('comment-delete-warning')).toHaveText('It will also be deleted on Gitea.')
      const box = await dialog.boundingBox()
      expect(box!.width).toBeGreaterThanOrEqual(370)
      await page.keyboard.press('Escape')

      await commentById(page, 'pending to delete').getByTestId('comment-menu').click()
      await page.getByRole('menuitem', { name: /^delete/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(page.getByTestId('comment-delete-warning')).toHaveCount(0)
    })

    test('F1 says the provider copy stays when the delete will not reach it', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      const me = userIdOf('user')
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: me, provider: 'gitea', status: 'posted', body: '<p>posted stays</p>', providerCommentId: '74', url: 'https://gitea.com/o/r/issues/1#issuecomment-74' })
      await openTask({ page, ...linked })

      await commentById(page, 'posted stays').getByTestId('comment-menu').click()
      await page.getByRole('menuitem', { name: /^delete/i }).click()
      await expect(page.getByTestId('comment-delete-warning')).toHaveText('The copy on Gitea stays.')
      await page.getByTestId('comment-delete-confirm').click()
      await expect(page.getByText('posted stays')).toHaveCount(0)
    })

    test('T-365 explains a refused send and keeps the draft', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea', { enabled: true, canPost: true }) })
      const answers = [
        { status: 403, text: 'You can\'t post comments to Gitea in this project' },
        { status: 409, text: 'Sending comments to Gitea is turned off' },
        { status: 429, text: 'Too many comments posted to Gitea in the last hour' },
      ]
      let current = 0
      await page.route(`**/module/comments/task/${linked.taskId}`, (route) =>
        route.request().method() === 'POST' ? route.fulfill({ status: answers[current].status, body: 'refused' }) : route.continue(),
      )
      await openTask({ page, ...linked })
      for (const [index, answer] of answers.entries()) {
        current = index
        await page.getByTestId('comment-outbound-switch').setChecked(true)
        await composer(page).fill(`draft ${index}`)
        await page.getByTestId('comment-submit').click()
        await expect(page.getByText(answer.text, { exact: true })).toBeVisible()
        await expect(composer(page)).toContainText(`draft ${index}`)
      }
    })
  })

  test.describe('the task Sync comments button', () => {
    test('T-366 is shown on a linked task only and reports each answer', async ({ page }) => {
      const linked = await linkedTask({ page, provider: 'gitea' })
      const unlinkedTask = await createTaskViaApi(page, { goalId: linked.goalId, description: 'Unlinked task' })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea') })
      const answers: Array<{ status: number; json?: unknown; headers?: Record<string, string> }> = [
        { status: 200, json: { response: { status: 'done', reason: null, imported: 2, updated: 1, deleted: 0, syncedAt: new Date().toISOString() } } },
        { status: 429, json: { retryAfterSeconds: 40 }, headers: { 'Retry-After': '40' } },
        { status: 200, json: { response: { status: 'failed', reason: 'provider_error', imported: 0, updated: 0, deleted: 0, syncedAt: new Date().toISOString() } } },
        { status: 200, json: { response: { status: 'in_progress', reason: null, imported: 0, updated: 0, deleted: 0, syncedAt: new Date().toISOString() } } },
        { status: 200, json: { response: { status: 'partial', reason: 'rate_limited', imported: 1, updated: 0, deleted: 0, syncedAt: new Date().toISOString() } } },
      ]
      let current = 0
      await page.route(`**/module/comments/task/${linked.taskId}/external/sync`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        await route.fulfill(answers[current])
      })
      const lists = counter()
      await page.route((url) => url.pathname === `/module/comments/task/${linked.taskId}`, async (route) => {
        if (route.request().method() === 'GET') lists.count++
        await route.continue()
      })
      await openTask({ page, ...linked })

      const button = page.getByTestId('comments-external-sync-button')
      await expect(button).toBeVisible()
      await expect(button).toHaveAccessibleName('Sync comments with Gitea')
      const listsBefore = lists.count
      await button.click()
      await expect(button).toBeDisabled()
      await expect(page.getByText('Comments synced', { exact: true })).toBeVisible()
      await expect(page.getByText('New: 2 · Updated: 1 · Removed: 0', { exact: true })).toBeVisible()
      await expect.poll(() => lists.count, { timeout: 15000 }).toBeGreaterThan(listsBefore)

      const toastWith = (text: string) => page.locator('li[data-slot="base"]').filter({ hasText: text })
      current = 4
      await button.click()
      await expect(toastWith('Not all comments were synced with Gitea')).toContainText('Gitea limited requests. Try again later.')
      current = 3
      await button.click()
      await expect(page.getByText('Comments are already being synced', { exact: true })).toBeVisible()
      current = 2
      await button.click()
      await expect(toastWith('Could not sync comments with Gitea')).toContainText('Gitea did not respond as expected. Try again later.')
      current = 1
      await button.click()
      await expect(page.getByText('Try again in 40 s', { exact: true })).toBeVisible()
      await expect(page.getByText('Comments were synced less than a minute ago. Try again shortly.', { exact: true })).toHaveCount(0)
      await expect(button).toBeDisabled()

      await openTask({ page, goalId: linked.goalId, taskId: unlinkedTask })
      await expect(page.getByTestId('comments-external-sync-button')).toHaveCount(0)
    })
  })

  test.describe('the integration card', () => {
    async function openIntegrations(page: Page, goalId: number) {
      const orgSlug = new URL(page.url()).pathname.split('/')[1]
      await page.goto(`/${orgSlug}/${goalId}/integrations`)
    }

    test('T-353/T-354 reports the real result of a manual Sync and ignores a second click while it runs', async ({ page }) => {
      const goalId = await createProjectViaApi(page, `Integrations sync ${STAMP}`)
      seedIntegration({ provider: 'github', goalId, repo: `e2e-sync/repo-${STAMP}`, commentEvents: 'subscribed' })
      const answers: Array<{ status: number; json?: unknown; body?: string; text: string }> = [
        { status: 200, json: { response: { synced: 1, status: 'done', reason: null, tasksCreated: 1, comments: 'started' } }, text: 'Issues synced. Comments are syncing in the background.' },
        { status: 200, json: { response: { synced: 0, status: 'in_progress', reason: null, tasksCreated: 0, comments: 'not_started' } }, text: '' },
        { status: 200, json: { response: { synced: 0, status: 'failed', reason: 'no_access', tasksCreated: 0, comments: 'not_started' } }, text: '' },
        { status: 200, json: { response: { synced: 0, status: 'failed', reason: 'provider_error', tasksCreated: 0, comments: 'not_started' } }, text: '' },
        { status: 200, json: { response: { synced: 0, status: 'done', reason: null, tasksCreated: 0, comments: 'already_running' } }, text: 'Comment sync is already running' },
        { status: 409, body: 'The integration is turned off', text: '' },
        { status: 500, body: 'boom', text: '' },
      ]
      let current = 0
      const hits = counter()
      await page.route('**/module/integrations/sync', async (route) => {
        hits.count++
        await new Promise((resolve) => setTimeout(resolve, current === 0 ? 2000 : 100))
        await route.fulfill(answers[current])
      })
      await openIntegrations(page, goalId)
      const syncButton = page.getByRole('button', { name: /^sync$/i })

      await syncButton.click()
      await expect(syncButton).toBeDisabled()
      await syncButton.click({ force: true })
      await expect(page.getByText(answers[0].text, { exact: true })).toBeVisible({ timeout: 5000 })
      expect(hits.count).toBe(1)

      current = 4
      await syncButton.click()
      await expect(page.getByRole('region', { name: /Notifications/ }).locator('li').filter({ hasText: answers[4].text })).toBeVisible()

      const toasts = page.getByRole('region', { name: /Notifications/ }).locator('li').filter({ hasNotText: REMINDER_TEXT })
      for (const index of [2, 3, 5, 6]) {
        current = index
        await page.reload()
        const before = await toasts.count()
        await page.getByRole('button', { name: /^sync$/i }).click()
        await expect(toasts).toHaveCount(before + 1)
        await expect(page.getByText(answers[0].text)).toHaveCount(0)
      }
    })

    test('T-355 shows the comment job and polls while it runs', async ({ page }) => {
      const goalId = await createProjectViaApi(page, `Integrations job ${STAMP}`)
      const integrationId = seedIntegration({ provider: 'github', goalId, repo: `e2e-job/repo-${STAMP}`, commentEvents: 'subscribed' })
      setCommentSyncState({ integrationId, state: null })
      const sync = (state: string, extra: Record<string, unknown> = {}) => ({
        state, startedAt: new Date().toISOString(), finishedAt: null, issuesDone: 3, issuesTotal: 10, imported: 4, updated: 1, deleted: 2, reason: null, ...extra,
      })
      let commentSync: Record<string, unknown> = sync('running')
      const gets = counter()
      await page.route(`**/module/integrations?projectId=${goalId}`, async (route) => {
        gets.count++
        const response = await route.fetch()
        const json = await response.json()
        for (const item of json.response) if (item.id === integrationId) item.commentSync = commentSync
        await route.fulfill({ response, json })
      })
      await openIntegrations(page, goalId)
      const status = page.getByTestId('integration-comment-sync-status')
      await expect(status).toHaveText('Syncing comments: 3 of 10 issues')
      await expect(page.getByTestId('integration-sync')).toBeDisabled()
      await expect.poll(() => gets.count, { timeout: 11000 }).toBeGreaterThanOrEqual(2)

      commentSync = sync('partial', { finishedAt: new Date().toISOString(), reason: 'too_many_comments' })
      await expect(status).toContainText('Comments partly synced. Some comments were not synced: the limit of comments per issue was reached.', { timeout: 11000 })
      await expect(page.getByTestId('integration-sync')).toBeEnabled()
      await page.reload()
      commentSync = sync('running')
      await expect(status).toHaveText('Syncing comments: 3 of 10 issues', { timeout: 15000 })
      commentSync = sync('done', { finishedAt: new Date().toISOString() })
      await expect(status).toHaveText('Comments synced: new 4 · updated 1 · removed 2', { timeout: 11000 })
      const settled = gets.count
      await page.waitForTimeout(6000)
      expect(gets.count).toBe(settled)
    })

    test('T-356 warns when comment events do not arrive', async ({ page }) => {
      const goalId = await createProjectViaApi(page, `Integrations events ${STAMP}`)
      seedIntegration({ provider: 'github', goalId, repo: `e2e-ev/failed-${STAMP}`, commentEvents: 'failed' })
      seedIntegration({ provider: 'gitea', goalId, repo: `e2e-ev/ok-${STAMP}`, commentEvents: 'subscribed' })
      await openIntegrations(page, goalId)
      const notices = page.getByTestId('integration-comment-events-notice')
      await expect(notices).toHaveCount(1)
      await expect(notices.first()).toContainText('New comments don\'t arrive automatically')
    })

    test('T-369 lets a manager change the comment settings', async ({ page }) => {
      const goalId = await createProjectViaApi(page, `Integrations settings ${STAMP}`)
      const integrationId = seedIntegration({ provider: 'github', goalId, repo: `e2e-set/repo-${STAMP}`, commentEvents: 'subscribed' })
      const sent = counter()
      await page.route('**/module/integrations/comment-settings', async (route) => {
        sent.count++
        sent.bodies.push(route.request().postDataJSON())
        await route.continue()
      })
      await openIntegrations(page, goalId)
      await expect(page.getByText('Send comments from TaskView')).toBeVisible()
      await expect(page.getByTestId('integration-comment-settings-default')).toBeDisabled()
      await expect(page.getByText(/posted from the account that connected this integration/)).toBeVisible()
      await page.getByTestId('integration-comment-settings-send').click()
      await expect.poll(() => sent.count).toBe(1)
      expect(sent.bodies[0]).toEqual({ integrationId, sendComments: true })
      await expect(page.getByTestId('integration-comment-settings-send')).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('integration-comment-settings-default')).toBeEnabled()
      await page.getByTestId('integration-comment-settings-default').click()
      await expect.poll(() => sent.count).toBe(2)
      expect(sent.bodies[1]).toEqual({ integrationId, composerDefaultOn: true })
    })

    test('T-370 fits the composer, status and card on a phone screen', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      seedSent({ taskId: linked.taskId, integrationId: linked.integrationId, authorId: userIdOf('user'), provider: 'gitea', status: 'failed', error: 'provider_error', body: '<p>phone failed</p>' })
      await stubExternal({ page, taskId: linked.taskId, body: externalInfo('gitea', { enabled: true, canPost: true, repoPublic: true }) })
      await openTask({ page, ...linked })
      await page.getByTestId('comment-outbound-switch').click()
      await expect(page.getByTestId('comment-outbound-public-warning')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      for (const id of ['comment-outbound-retry', 'comments-external-sync-button']) {
        expect((await page.getByTestId(id).first().boundingBox())!.height, `${id} tap target`).toBeGreaterThanOrEqual(32)
      }

      await openIntegrations(page, linked.goalId)
      await expect(page.getByTestId('integration-comment-settings-send')).toBeVisible({ timeout: 15000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    })
  })

  test.describe('another member', () => {
    test('T-360/T-372 shows the switch only with the permission and nothing without comment view', async ({ page, browser }) => {
      const linked = await linkedTask({ page, provider: 'gitea', sendComments: true })
      seedImported({ taskId: linked.taskId, provider: 'gitea', providerCommentId: '2001', login: 'giteauser', body: '<p>visible to readers</p>' })
      const token = (await (await page.request.post(`${E2E_API_URL}/module/auth/login`, { form: { login: 'user', password: 'user1!#Q' } })).json()).access as string
      const auth = { Authorization: `Bearer ${token}` }
      const invited = await page.request.post(`${E2E_API_URL}/module/collaboration`, { data: { goalId: linked.goalId, email: emailOf(INBOX_COLLEAGUE.login) }, headers: auth })
      const collabId = (await invited.json()).response.id as number
      const roles = (await (await page.request.get(`${E2E_API_URL}/module/collaborationroles/${linked.goalId}`, { headers: auth })).json()).response as { id: number; name: string }[]
      const editor = roles.find((role) => role.name === 'editor')!
      await page.request.patch(`${E2E_API_URL}/module/collaboration`, { data: { userId: collabId, goalId: linked.goalId, roles: [editor.id] }, headers: auth })

      const context = await browser.newContext()
      const colleague = await context.newPage()
      await signIn({ page: colleague, login: INBOX_COLLEAGUE.login, password: INBOX_COLLEAGUE.password })
      await openTask({ page: colleague, ...linked })
      await expect(commentById(colleague, 'visible to readers')).toBeVisible()
      await expect(colleague.getByTestId('comment-outbound-switch')).toHaveCount(0)

      const permissions = (await (await page.request.get(`${E2E_API_URL}/module/collaborationroles/all-permissions`, { headers: auth })).json()).response as { id: number; name: string }[]
      const post = permissions.find((permission) => permission.name === 'comment_can_post_external')!
      const view = permissions.find((permission) => permission.name === 'comment_can_view')!
      const colleagueToken = (await (await context.request.post(`${E2E_API_URL}/module/auth/login`, { form: { login: INBOX_COLLEAGUE.login, password: INBOX_COLLEAGUE.password } })).json()).access as string
      const postAs = () => context.request.post(`${E2E_API_URL}/module/comments/task/${linked.taskId}`, { data: { body: '<p>x</p>', postExternal: true }, headers: { Authorization: `Bearer ${colleagueToken}` } })
      expect((await postAs()).status()).toBe(403)
      await page.request.patch(`${E2E_API_URL}/module/collaborationroles/role-permission`, { data: { roleId: editor.id, permissionId: post.id }, headers: auth })
      await openTask({ page: colleague, ...linked })
      await expect(colleague.getByTestId('comment-outbound-switch')).toHaveCount(0)
      expect((await postAs()).status()).toBe(409)

      expect(post).toBeDefined()

      await page.request.patch(`${E2E_API_URL}/module/collaborationroles/role-permission`, { data: { roleId: editor.id, permissionId: view.id }, headers: auth })
      const orgSlug = new URL(colleague.url()).pathname.split('/')[1]
      await colleague.goto(`/${orgSlug}/${linked.goalId}/-1401`)
      await colleague.getByTestId(`task-item-${linked.taskId}`).click()
      await expect(colleague.getByTestId('task-detail-title')).toBeVisible()
      await expect(colleague.getByText('visible to readers')).toHaveCount(0)
      await expect(colleague.getByTestId('comments-external-sync-button')).toHaveCount(0)
      await context.close()
    })
  })

  test('T-371 has every new text in all five locales with the same placeholders', async () => {
    const localeDir = path.join(E2E_DIR, '..', 'src', 'locales')
    const load = async (file: string) => (await import(path.join(localeDir, file))).default as Record<string, unknown>
    const pick = (tree: Record<string, unknown>, dotted: string) =>
      dotted.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), tree)
    const keys = [
      'comments.external.openOriginal', 'comments.external.continued', 'comments.external.readOnly', 'comments.external.replyLocal', 'comments.external.deleted',
      'comments.external.syncButton', 'comments.external.syncDone', 'comments.external.syncResult', 'comments.external.syncThrottled', 'comments.external.syncFailed',
      'comments.external.syncInProgress', 'comments.outbound.switch', 'comments.outbound.publicWarning', 'comments.outbound.postAs', 'comments.outbound.changeName',
      'comments.outbound.sending', 'comments.outbound.posted', 'comments.outbound.failed', 'comments.outbound.retry', 'comments.outbound.deletedRemote',
      'comments.outbound.deleteWarning', 'comments.outbound.replyPosted', 'comments.errors.externalForbidden', 'comments.errors.externalUnavailable',
      'comments.errors.externalRateLimited', 'comments.errors.retryFailed', 'comments.errors.parentDeletedExternal', 'comments.errors.externalReadOnly',
      'integrations.comments.sendTitle', 'integrations.comments.sendHint', 'integrations.comments.sendHintApp', 'integrations.comments.defaultOnTitle',
      'integrations.syncStarted', 'integrations.commentSyncRunning', 'integrations.commentSyncDone', 'integrations.commentSyncPartial', 'integrations.commentSyncFailed',
      'integrations.commentsAlreadyRunning', 'integrations.commentEventsMissing', 'integrations.commentEventsMissingHint', 'integrations.githubAppCommentsHint',
      'integrations.syncInProgress', 'integrations.syncFailedNoAccess', 'integrations.syncFailedProvider',
    ]
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    const en = await load('en.ts')
    for (const file of ['ru.ts', 'de.ts', 'es.ts', 'pt-br.ts']) {
      const other = await load(file)
      for (const key of keys) {
        const reference = pick(en, key)
        const translated = pick(other, key)
        expect(typeof reference, `en ${key}`).toBe('string')
        expect(typeof translated, `${file} ${key}`).toBe('string')
        expect((translated as string).length, `${file} ${key}`).toBeGreaterThan(0)
        expect(placeholders(translated as string), `${file} ${key}`).toEqual(placeholders(reference as string))
      }
      for (const dropped of ['comments.external.image', 'integrations.lastSynced', 'integrations.syncPartial']) expect(pick(other, dropped), `${file} ${dropped}`).toBeUndefined()
    }
    for (const dropped of ['comments.external.image', 'integrations.lastSynced', 'integrations.syncPartial']) expect(pick(en, dropped), dropped).toBeUndefined()
  })
})
