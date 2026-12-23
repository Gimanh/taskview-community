import { test, expect, request as pwRequest, type Page } from '@playwright/test'
import en from '../src/locales/en'
import ru from '../src/locales/ru'
import de from '../src/locales/de'
import es from '../src/locales/es'
import ptBr from '../src/locales/pt-br'
import { isPrivateFeedHost, maskFeedUrl, webcalUrl } from '../src/components/features/calendar-feed/calendarFeed.helpers'
import { CALENDAR_FEED_PEER_USER, CALENDAR_FEED_USER } from './fixtures/auth'
import { setEnglishLocale } from './test-helpers'
import { E2E_API_URL } from './e2e-env'
import type {
  CalendarFeedE2eCallArgs,
  CalendarFeedE2eCallResult,
  CalendarFeedE2eGate,
  CalendarFeedE2eGateArgs,
  CalendarFeedE2eIcsArgs,
  CalendarFeedE2eLocaleTree,
  CalendarFeedE2eMockStateArgs,
  CalendarFeedE2eOpenArgs,
  CalendarFeedE2eOrganization,
  CalendarFeedE2eSession,
  CalendarFeedE2eSignInArgs,
  CalendarFeedE2eState,
  CalendarFeedE2eUser,
} from './calendar-feed.spec.types'

/**
 * Calendar subscription feed (#170): the settings page, its link, its two settings and the regenerate / turn off
 * actions, as a user meets them. Every test that changes the feed turns it off through the API first.
 */
const API_URL = E2E_API_URL
const FEED_PATH = '/module/calendar-feed'
const REGENERATE_PATH = `${FEED_PATH}/regenerate`
const MOBILE = { width: 390, height: 844 }
const LOCALE_KEY = 'store_task_view.task_view.locale'
const stamp = Date.now()

const TEXT = {
  created: 'Link created',
  copied: 'Link copied',
  copyFailed: 'Couldn\'t copy. Show the link, select it and copy it manually.',
  saved: 'Feed settings saved',
  saveFailed: 'Couldn\'t save the feed settings. Try again.',
  loadFailed: 'Couldn\'t load the calendar subscription.',
  regenerated: 'New link created. Add it to your calendar again.',
  turnedOff: 'Calendar subscription turned off',
  turnedOffElsewhere: 'The calendar subscription was turned off on another device.',
  actionFailed: 'Something went wrong. Try again.',
  urlUnavailable: 'This link can\'t be shown. Regenerate it to get a new one.',
  encryptionUnavailable: 'Calendar subscriptions need ENCRYPTION_KEY on the server. Ask your administrator.',
  includeMine: 'Only tasks assigned to me',
  includeAll: 'All tasks of projects I can see',
  showCompleted: 'Show completed tasks',
  lastCheckedNever: 'Last checked by a calendar app: not yet',
  toolbarHint: 'Subscribe in Google, Apple or Outlook',
}

// sessions.deleteAllConfirm before #170; the feature adds that the calendar link is turned off too
const DELETE_ALL_CONFIRM_BEFORE: Record<string, string> = {
  en: 'Are you sure you want to end all other sessions? All devices except the current one will be logged out.',
  ru: 'Вы уверены, что хотите завершить все остальные сессии? Все устройства кроме текущего будут разлогинены.',
  de: 'Sind Sie sicher, dass Sie alle anderen Sitzungen beenden möchten? Alle Geräte außer dem aktuellen werden abgemeldet.',
  es: '¿Seguro que quieres finalizar todas las demás sesiones? Todos los dispositivos excepto el actual cerrarán la sesión.',
  'pt-BR': 'Tem certeza de que deseja encerrar todas as outras sessões? Todos os dispositivos, exceto o atual, serão desconectados.',
}

const LOCALES: Record<string, unknown> = { en, ru, de, es, 'pt-BR': ptBr }

let owner: CalendarFeedE2eSession
let peer: CalendarFeedE2eSession
let secondOrg: CalendarFeedE2eOrganization
let projectId = 0

async function call<T>(args: CalendarFeedE2eCallArgs): Promise<CalendarFeedE2eCallResult<T>> {
  const response = await args.session.api[args.method](`${API_URL}${args.path}`, {
    ...(args.data === undefined ? {} : { data: args.data }),
    headers: { Authorization: `Bearer ${args.session.token}` },
  })
  const text = await response.text()
  let body: T | null = null
  try {
    body = (JSON.parse(text) as { response: T }).response ?? null
  } catch {
    body = null
  }
  return { status: response.status(), body }
}

async function openSession(user: CalendarFeedE2eUser): Promise<CalendarFeedE2eSession> {
  const api = await pwRequest.newContext()
  const login = await api.post(`${API_URL}/module/auth/login`, { form: { login: user.login, password: user.password } })
  expect(login.status()).toBe(200)
  const token = (await login.json()).access as string
  const userId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).userData.id as number
  const session = { api, token } as CalendarFeedE2eSession
  const orgs = await call<CalendarFeedE2eOrganization[]>({ session, method: 'get', path: '/module/organizations' })
  expect(orgs.status).toBe(200)
  const personal = orgs.body!.find((org) => org.isPersonal && org.ownerId === userId)
  expect(personal, `${user.login} has a personal workspace`).toBeTruthy()
  session.personal = personal!
  return session
}

async function feedState(session: CalendarFeedE2eSession): Promise<CalendarFeedE2eState> {
  const res = await call<CalendarFeedE2eState>({ session, method: 'get', path: FEED_PATH })
  expect(res.status).toBe(200)
  return res.body!
}

/** Off, with the default settings, whatever state an earlier test left */
async function resetFeed(session: CalendarFeedE2eSession): Promise<void> {
  const created = await call({ session, method: 'post', path: FEED_PATH, data: { locale: 'en' } })
  expect([200, 409]).toContain(created.status)
  const patched = await call({ session, method: 'patch', path: FEED_PATH, data: { scope: 'assigned', includeCompleted: false, locale: 'en' } })
  expect(patched.status).toBe(200)
  const off = await call<CalendarFeedE2eState>({ session, method: 'delete', path: FEED_PATH })
  expect(off.status).toBe(200)
  expect(off.body!.enabled).toBe(false)
}

async function turnOnFeed(session: CalendarFeedE2eSession): Promise<CalendarFeedE2eState> {
  await resetFeed(session)
  const res = await call<CalendarFeedE2eState>({ session, method: 'post', path: FEED_PATH, data: { locale: 'en' } })
  expect(res.status).toBe(200)
  expect(res.body!.url).toMatch(/\/module\/calendar-feed\/ics\/tvc_[0-9a-f]{64}\.ics$/)
  return res.body!
}

async function icsStatus(args: CalendarFeedE2eIcsArgs): Promise<number> {
  const response = await args.api.get(`${API_URL}${new URL(args.url).pathname}`)
  return response.status()
}

function tokenOf(url: string): string {
  const match = url.match(/tvc_[0-9a-f]{64}/)
  if (!match) throw new Error(`No feed token in ${url}`)
  return match[0]
}

const last4 = (url: string) => tokenOf(url).slice(-4)

async function signIn(args: CalendarFeedE2eSignInArgs) {
  await args.page.goto('/')
  await setEnglishLocale(args.page)
  await args.page.reload()
  await args.page.getByRole('tab', { name: /password/i }).click()
  await args.page.getByTestId('login-input').fill(args.user.login)
  await args.page.getByTestId('password-input').fill(args.user.password)
  await args.page.getByTestId('sign-in-button').click()
  await args.page.waitForURL((url) => url.pathname !== '/', { timeout: 15000 })
}

const createButton = (page: Page) => page.getByTestId('calendar-feed-create')
const linkBox = (page: Page) => page.getByTestId('calendar-feed-link-box')
const urlUnavailable = (page: Page) => page.getByTestId('calendar-feed-url-unavailable')
const toast = (page: Page, text: string) => page.getByRole('region', { name: /Notifications/ }).getByText(text)
const scopeRadio = (page: Page, label: string) => page.getByRole('radio', { name: label })
const completedSwitch = (page: Page) => page.getByRole('switch', { name: TEXT.showCompleted })

async function openFeedPage(args: CalendarFeedE2eOpenArgs) {
  await args.page.goto(`/${args.slug}/calendar-feed`)
  await expect(createButton(args.page).or(linkBox(args.page)).or(urlUnavailable(args.page))).toBeVisible({ timeout: 10000 })
}

/** What the link box shows: the masked or the full link */
async function boxText(page: Page): Promise<string> {
  return linkBox(page).evaluate((el) => {
    const input = el instanceof HTMLInputElement ? el : el.querySelector('input')
    return (input ? input.value : el.textContent ?? '').trim()
  })
}

async function storageDump(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump: string[] = []
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index++) {
        const key = store.key(index)!
        dump.push(key, store.getItem(key) ?? '')
      }
    }
    return dump.join('\n')
  })
}

async function resume(page: Page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
}

/** Holds matching requests until released, to look at the page while they are pending */
async function gate(args: CalendarFeedE2eGateArgs): Promise<CalendarFeedE2eGate> {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  let held = 0
  await args.page.route((url) => url.pathname === args.pathname, async (route) => {
    if (route.request().method() !== args.method) return route.fallback()
    held++
    await opened
    await route.continue()
  })
  return { release: () => open(), held: () => held }
}

async function mockState(args: CalendarFeedE2eMockStateArgs) {
  await args.page.route((url) => url.pathname === FEED_PATH, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: args.state }) })
  })
}

function countRequests(page: Page, method: string, pathname: string): () => number {
  let count = 0
  page.on('request', (request) => {
    if (request.method() === method && new URL(request.url()).pathname === pathname) count++
  })
  return () => count
}

function keyPaths(tree: CalendarFeedE2eLocaleTree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : keyPaths(value, `${prefix}${key}.`))
}

function leafValues(tree: CalendarFeedE2eLocaleTree): unknown[] {
  return Object.values(tree).flatMap((value) => (typeof value === 'object' && value !== null ? leafValues(value) : [value]))
}

const feedTree = (locale: string) => (LOCALES[locale] as { calendarFeed: CalendarFeedE2eLocaleTree }).calendarFeed

test.describe('Calendar subscription feed', () => {
  // One account and one feed for the whole file: the tests run in order in one worker, and a failure does not
  // skip the rest because each test resets the feed itself
  test.describe.configure({ mode: 'default' })
  test.setTimeout(60_000)

  test.beforeAll(async () => {
    owner = await openSession(CALENDAR_FEED_USER)
    peer = await openSession(CALENDAR_FEED_PEER_USER)
    await resetFeed(peer)
    const org = await call<CalendarFeedE2eOrganization>({ session: owner, method: 'post', path: '/module/organizations', data: { name: `Feed second org ${stamp}` } })
    expect(org.status).toBe(200)
    secondOrg = org.body!
    const project = await call<{ id: number }>({ session: owner, method: 'post', path: '/module/goals', data: { name: `Feed toolbar ${stamp}`, organizationId: owner.personal.id } })
    expect(project.status).toBe(200)
    projectId = project.body!.id
  })

  test.afterAll(async () => {
    await call({ session: owner, method: 'delete', path: '/module/goals', data: { goalId: projectId } }).catch(() => {})
    await call({ session: owner, method: 'delete', path: `/module/organizations/${secondOrg.id}` }).catch(() => {})
    await resetFeed(owner).catch(() => {})
    await owner.api.dispose()
    await peer.api.dispose()
  })

  test.beforeEach(async () => {
    await resetFeed(owner)
  })

  test('T-136 the settings hub leads to the feed page on desktop and at phone width', async ({ page }) => {
    const slug = owner.personal.slug
    await signIn({ page, user: CALENDAR_FEED_USER })
    await page.goto(`/${slug}`)

    await page.getByTestId('user-menu').click()
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${slug}/settings$`))
    await page.getByTestId('settings-row-calendar-feed').click()
    await expect(page).toHaveURL(new RegExp(`/${slug}/calendar-feed$`))
    await expect(createButton(page)).toBeVisible()
    await expect(linkBox(page)).toHaveCount(0)

    await page.setViewportSize(MOBILE)
    await page.goto(`/${slug}`)
    await page.locator('[data-tour="nav-settings"]').click()
    await page.getByTestId('settings-row-calendar-feed').click()
    await expect(page).toHaveURL(new RegExp(`/${slug}/calendar-feed$`))
    await expect(createButton(page)).toBeVisible()
  })

  test('T-137 a double click on Create sends one request, shows the loading state, then the link', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    const creates = countRequests(page, 'POST', FEED_PATH)
    const held = await gate({ page, method: 'POST', pathname: FEED_PATH })

    await createButton(page).dblclick()
    await expect(createButton(page)).toBeDisabled()
    held.release()

    await expect(toast(page, TEXT.created)).toBeVisible()
    await expect(linkBox(page)).toBeVisible()
    expect(creates()).toBe(1)
    expect((await feedState(owner)).enabled).toBe(true)
  })

  test('T-138 the link is masked until revealed, and masked again on the second click', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    const masked = await boxText(page)
    expect(masked).not.toContain('tvc_')
    expect(masked).toContain(new URL(state.url!).host)
    expect(masked).toContain('…')
    expect(masked).toContain(last4(state.url!))

    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(masked)
  })

  test('T-139 Copy puts the full link on the clipboard and keeps the box masked', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    const masked = await boxText(page)
    const copyButton = page.getByTestId('calendar-feed-copy')
    const iconBefore = await copyButton.locator('svg, span[class*="i-"]').first().evaluate((node) => node.outerHTML)

    await copyButton.click()

    await expect(toast(page, TEXT.copied)).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(state.url)
    await expect.poll(() => copyButton.locator('svg, span[class*="i-"]').first().evaluate((node) => node.outerHTML)).not.toBe(iconBefore)
    expect(await boxText(page)).toBe(masked)
  })

  test('T-140 a failed copy says so and reveals the link for a manual copy', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Clipboard.prototype, 'writeText', {
        configurable: true,
        value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
      })
    })
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    await page.getByTestId('calendar-feed-copy').click()

    await expect(toast(page, TEXT.copyFailed)).toBeVisible()
    await expect.poll(() => boxText(page)).toBe(state.url)
    const userSelect = await linkBox(page).evaluate((el) => getComputedStyle(el).userSelect)
    expect(userSelect).not.toBe('none')
  })

  test('T-141 the link never lands in browser storage or in an address', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const addresses: string[] = []
    page.on('framenavigated', (frame) => addresses.push(frame.url()))
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    await createButton(page).click()
    await expect(linkBox(page)).toBeVisible()
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toContain('tvc_')
    await page.getByTestId('calendar-feed-copy').click()
    await expect(toast(page, TEXT.copied)).toBeVisible()
    await page.reload()
    await expect(linkBox(page)).toBeVisible()

    expect(await storageDump(page)).not.toContain('tvc_')
    expect(addresses.length).toBeGreaterThan(0)
    expect(addresses.filter((address) => address.includes('tvc_'))).toEqual([])
  })

  test('T-142 a reload shows the same link', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)

    await page.reload()
    await expect(linkBox(page)).toBeVisible()
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)
  })

  test('T-143 the two settings save on change, keep the link and persist', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)
    await expect(scopeRadio(page, TEXT.includeMine)).toBeChecked()

    const scopeSave = await gate({ page, method: 'PATCH', pathname: FEED_PATH })
    await scopeRadio(page, TEXT.includeAll).click()
    await expect(scopeRadio(page, TEXT.includeAll)).toBeDisabled()
    scopeSave.release()
    await expect(toast(page, TEXT.saved).first()).toBeVisible()
    await expect(scopeRadio(page, TEXT.includeAll)).toBeEnabled()
    await expect(page.getByRole('button', { name: /^Save$/ })).toHaveCount(0)
    expect(await boxText(page)).toBe(state.url)
    expect((await feedState(owner)).scope).toBe('visible')
    await page.unrouteAll({ behavior: 'wait' })

    await expect(completedSwitch(page)).not.toBeChecked()
    const completedSave = await gate({ page, method: 'PATCH', pathname: FEED_PATH })
    await completedSwitch(page).click()
    await expect(completedSwitch(page)).toBeDisabled()
    completedSave.release()
    await expect(completedSwitch(page)).toBeEnabled()
    await expect(toast(page, TEXT.saved).last()).toBeVisible()
    expect(await boxText(page)).toBe(state.url)
    const saved = await feedState(owner)
    expect(saved.includeCompleted).toBe(true)
    expect(saved.url).toBe(state.url)

    await page.reload()
    await expect(scopeRadio(page, TEXT.includeAll)).toBeChecked()
    await expect(completedSwitch(page)).toBeChecked()
  })

  test('T-144 a failed save puts the setting back and says so', async ({ page }) => {
    await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await page.route((url) => url.pathname === FEED_PATH, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await route.fulfill({ status: 500, body: '' })
    })
    await openFeedPage({ page, slug: owner.personal.slug })

    await scopeRadio(page, TEXT.includeAll).click()

    await expect(toast(page, TEXT.saveFailed)).toBeVisible()
    await expect(scopeRadio(page, TEXT.includeMine)).toBeChecked()
    await expect(scopeRadio(page, TEXT.includeAll)).not.toBeChecked()
    expect((await feedState(owner)).scope).toBe('assigned')
  })

  test('T-145 a save after the feed was turned off elsewhere shows the Off state', async ({ page }) => {
    await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await expect(linkBox(page)).toBeVisible()
    expect((await call({ session: owner, method: 'delete', path: FEED_PATH })).status).toBe(200)

    await scopeRadio(page, TEXT.includeAll).click()

    await expect(toast(page, TEXT.turnedOffElsewhere)).toBeVisible()
    await expect(createButton(page)).toBeVisible()
    await expect(linkBox(page)).toHaveCount(0)
  })

  test('T-146 Regenerate asks first; Cancel keeps the link, confirming replaces it', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    const masked = await boxText(page)

    await page.getByTestId('calendar-feed-regenerate').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByTestId('calendar-feed-cancel').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await feedState(owner)).url).toBe(state.url)
    expect(await icsStatus({ api: owner.api, url: state.url! })).toBe(200)

    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)
    await page.getByTestId('calendar-feed-regenerate').click()
    await page.getByTestId('calendar-feed-confirm').click()

    await expect(toast(page, TEXT.regenerated)).toBeVisible()
    const fresh = await feedState(owner)
    expect(fresh.url).not.toBe(state.url)
    await expect.poll(() => boxText(page)).toContain(last4(fresh.url!))
    const shown = await boxText(page)
    expect(shown).not.toContain('tvc_')
    expect(shown).not.toBe(masked)
    expect(await icsStatus({ api: owner.api, url: state.url! })).toBe(404)
    expect(await icsStatus({ api: owner.api, url: fresh.url! })).toBe(200)
  })

  test('T-147 Turn off asks first, stops the link and keeps the settings for the next link', async ({ page }) => {
    const state = await turnOnFeed(owner)
    expect((await call({ session: owner, method: 'patch', path: FEED_PATH, data: { scope: 'visible', includeCompleted: true } })).status).toBe(200)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    await page.getByTestId('calendar-feed-turn-off').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByTestId('calendar-feed-confirm').click()

    await expect(toast(page, TEXT.turnedOff)).toBeVisible()
    await expect(createButton(page)).toBeVisible()
    await expect(linkBox(page)).toHaveCount(0)
    expect(await icsStatus({ api: owner.api, url: state.url! })).toBe(404)

    await createButton(page).click()
    await expect(linkBox(page)).toBeVisible()
    const again = await feedState(owner)
    expect(again.enabled).toBe(true)
    expect(again.url).not.toBe(state.url)
    expect(again.scope).toBe('visible')
    expect(again.includeCompleted).toBe(true)
    await expect(scopeRadio(page, TEXT.includeAll)).toBeChecked()
    await expect(completedSwitch(page)).toBeChecked()
  })

  test('T-148 the confirmation windows are fullscreen at phone width and not on desktop', async ({ page }) => {
    await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    for (const action of ['calendar-feed-regenerate', 'calendar-feed-turn-off']) {
      await page.getByTestId(action).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      const desktop = await page.getByRole('dialog').boundingBox()
      expect(desktop).not.toBeNull()
      expect(desktop!.width).toBeLessThan(page.viewportSize()!.width - 100)
      await page.getByTestId('calendar-feed-cancel').click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }

    await page.setViewportSize(MOBILE)
    for (const action of ['calendar-feed-regenerate', 'calendar-feed-turn-off']) {
      await page.getByTestId(action).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect.poll(async () => (await page.getByRole('dialog').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(MOBILE.width - 2)
      await expect.poll(async () => (await page.getByRole('dialog').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(MOBILE.height - 2)
      await page.getByTestId('calendar-feed-cancel').click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
  })

  test('T-149 confirming Regenerate twice while it is pending sends one request', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    const regenerations = countRequests(page, 'POST', REGENERATE_PATH)
    const held = await gate({ page, method: 'POST', pathname: REGENERATE_PATH })

    await page.getByTestId('calendar-feed-regenerate').click()
    await page.getByTestId('calendar-feed-confirm').dblclick()
    await expect(page.getByTestId('calendar-feed-confirm')).toBeDisabled()
    held.release()

    await expect(toast(page, TEXT.regenerated)).toBeVisible()
    expect(regenerations()).toBe(1)
    expect(held.held()).toBe(1)
    expect((await feedState(owner)).url).not.toBe(state.url)
  })

  test('T-150 Create without an encryption key on the server explains it and stays Off', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await page.route((url) => url.pathname === FEED_PATH, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'encryption_not_configured' })
    })
    await openFeedPage({ page, slug: owner.personal.slug })

    await createButton(page).click()

    await expect(toast(page, TEXT.encryptionUnavailable)).toBeVisible()
    await expect(createButton(page)).toBeVisible()
    await expect(linkBox(page)).toHaveCount(0)
  })

  test('T-150 Create when another device already turned the feed on shows it without an error', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await expect(createButton(page)).toBeVisible()
    const elsewhere = await call<CalendarFeedE2eState>({ session: owner, method: 'post', path: FEED_PATH, data: { locale: 'en' } })
    expect(elsewhere.status).toBe(200)

    const conflict = page.waitForResponse((response) => new URL(response.url()).pathname === FEED_PATH && response.request().method() === 'POST')
    await createButton(page).click()
    expect((await conflict).status()).toBe(409)

    await expect(linkBox(page)).toBeVisible()
    await expect(toast(page, TEXT.actionFailed)).toHaveCount(0)
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(elsewhere.body!.url)
  })

  test('T-151 a link the server cannot show offers Regenerate and no Copy', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await mockState({
      page,
      state: { enabled: true, url: null, scope: 'assigned', includeCompleted: false, locale: 'en', createdAt: new Date().toISOString(), lastAccessedAt: null },
    })
    await openFeedPage({ page, slug: owner.personal.slug })

    await expect(page.getByText(TEXT.urlUnavailable)).toBeVisible()
    await expect(page.getByTestId('calendar-feed-regenerate')).toBeVisible()
    await expect(page.getByTestId('calendar-feed-copy')).toHaveCount(0)
    await expect(createButton(page)).toHaveCount(0)
  })

  test('T-152 a failed load shows an error with Try again and no Create button', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await page.route((url) => url.pathname === FEED_PATH, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await route.fulfill({ status: 500, body: '' })
    })
    await page.goto(`/${owner.personal.slug}/calendar-feed`)

    await expect(page.getByText(TEXT.loadFailed)).toBeVisible()
    await expect(createButton(page)).toHaveCount(0)

    await page.unrouteAll({ behavior: 'wait' })
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(createButton(page)).toBeVisible()
    await expect(page.getByText(TEXT.loadFailed)).toHaveCount(0)
  })

  test('T-153 "last checked" moves from "not yet" to a time once a calendar app fetched the link', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await createButton(page).click()
    await expect(page.getByTestId('calendar-feed-last-checked')).toHaveText(TEXT.lastCheckedNever)

    const state = await feedState(owner)
    expect(await icsStatus({ api: owner.api, url: state.url! })).toBe(200)

    await expect(async () => {
      await resume(page)
      await expect(page.getByTestId('calendar-feed-last-checked')).toContainText('less than a minute ago', { timeout: 1000 })
    }).toPass({ timeout: 15000 })
  })

  test('T-154 another open tab catches up with Regenerate and Turn off when it comes back', async ({ browser }) => {
    const state = await turnOnFeed(owner)
    const first = await browser.newContext()
    const second = await browser.newContext()
    try {
      const pageA = await first.newPage()
      const pageB = await second.newPage()
      await signIn({ page: pageA, user: CALENDAR_FEED_USER })
      await signIn({ page: pageB, user: CALENDAR_FEED_USER })
      await openFeedPage({ page: pageA, slug: owner.personal.slug })
      await openFeedPage({ page: pageB, slug: owner.personal.slug })
      await pageB.getByTestId('calendar-feed-reveal').click()
      await expect.poll(() => boxText(pageB)).toBe(state.url)

      await pageA.getByTestId('calendar-feed-regenerate').click()
      await pageA.getByTestId('calendar-feed-confirm').click()
      await expect(toast(pageA, TEXT.regenerated)).toBeVisible()
      const fresh = await feedState(owner)

      await expect(async () => {
        await resume(pageB)
        const shown = await boxText(pageB)
        expect(shown).toContain(last4(fresh.url!))
        expect(shown).not.toContain(last4(state.url!))
      }).toPass({ timeout: 15000 })

      await pageA.getByTestId('calendar-feed-turn-off').click()
      await pageA.getByTestId('calendar-feed-confirm').click()
      await expect(createButton(pageA)).toBeVisible()

      await expect(async () => {
        await resume(pageB)
        await expect(createButton(pageB)).toBeVisible({ timeout: 1000 })
      }).toPass({ timeout: 15000 })
      await expect(linkBox(pageB)).toHaveCount(0)
    } finally {
      await first.close()
      await second.close()
    }
  })

  test('T-155 the private-server warning shows for a local link and not for a public one', async ({ page }) => {
    const state = await turnOnFeed(owner)
    expect(new URL(state.url!).host).toBe(new URL(API_URL).host)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await expect(page.getByTestId('calendar-feed-private-warning')).toBeVisible()

    await mockState({
      page,
      state: { ...state, url: `https://tasks.example.com/module/calendar-feed/ics/tvc_${'1'.repeat(64)}.ics` },
    })
    await page.reload()
    await expect(linkBox(page)).toBeVisible()
    await expect(page.getByTestId('calendar-feed-private-warning')).toHaveCount(0)
  })

  test('T-156 at phone width in German a long link fits without horizontal scroll and buttons are tappable', async ({ page }) => {
    await signIn({ page, user: CALENDAR_FEED_USER })
    await page.setViewportSize(MOBILE)
    await page.evaluate((key) => localStorage.setItem(key, 'de'), LOCALE_KEY)
    const host = `tasks-${'x'.repeat(13)}.example.com`
    const url = `https://${host}/module/calendar-feed/ics/tvc_${'a'.repeat(64)}.ics`
    expect(url.length).toBeGreaterThanOrEqual(120)
    await mockState({
      page,
      state: { enabled: true, url, scope: 'assigned', includeCompleted: false, locale: 'de', createdAt: new Date().toISOString(), lastAccessedAt: null },
    })
    await openFeedPage({ page, slug: owner.personal.slug })
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(url)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    const heights = await page.getByTestId('calendar-feed-page').getByRole('button').evaluateAll((buttons) =>
      buttons
        .filter((button) => (button as HTMLElement).offsetParent !== null)
        .map((button) => ({ name: button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '', height: button.getBoundingClientRect().height })))
    expect(heights.length).toBeGreaterThan(0)
    expect(heights.filter((button) => button.height < 44)).toEqual([])
  })

  test('T-157 every organization shows the same personal link', async ({ page }) => {
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })

    for (const slug of [owner.personal.slug, secondOrg.slug]) {
      await openFeedPage({ page, slug })
      await page.getByTestId('calendar-feed-reveal').click()
      await expect.poll(() => boxText(page)).toBe(state.url)
    }
  })

  test('T-158 the calendar toolbars lead to the feed page on desktop and leave the button out at phone width', async ({ page }) => {
    const slug = owner.personal.slug
    await signIn({ page, user: CALENDAR_FEED_USER })

    await page.goto(`/${slug}`)
    await page.getByTestId('main-view-calendar').click()
    await expect(page.locator('.tv-calendar')).toBeVisible({ timeout: 10000 })
    const mainButton = page.getByTestId('calendar-feed-toolbar-button')
    await expect(mainButton).toBeVisible()
    await mainButton.hover()
    await expect(page.getByRole('tooltip').getByText(TEXT.toolbarHint)).toBeVisible()
    await mainButton.click()
    await expect(page).toHaveURL(new RegExp(`/${slug}/calendar-feed$`))

    await page.goto(`/${slug}/${projectId}/calendar`)
    await expect(page.locator('.tv-calendar')).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('calendar-feed-toolbar-button')).toBeVisible()

    await page.setViewportSize(MOBILE)
    await page.reload()
    await expect(page.locator('.tv-calendar')).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('calendar-feed-toolbar-button')).toHaveCount(0)
  })

  test('T-159 the instructions have Google, Apple and Outlook tabs and Apple opens a webcal link', async ({ page }) => {
    await page.addInitScript(() => {
      const opened: string[] = []
      Object.defineProperty(window, '__feedOpened', { value: opened })
      window.open = ((target?: string | URL) => {
        opened.push(String(target))
        return null
      }) as typeof window.open
    })
    const state = await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })

    await expect(page.getByRole('tab', { name: 'Google' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Outlook' })).toBeVisible()
    await page.getByRole('tab', { name: 'Apple' }).click()
    await page.getByRole('button', { name: 'Add to Apple Calendar' }).click()

    const opened = await page.evaluate(() => (window as unknown as { __feedOpened: string[] }).__feedOpened)
    expect(opened).toEqual([state.url!.replace(/^https?:\/\//, 'webcal://')])
  })

  test('T-160 after sign-out the next account sees its own state and nothing of the previous link', async ({ page }) => {
    const state = await turnOnFeed(owner)
    const token = tokenOf(state.url!)
    await signIn({ page, user: CALENDAR_FEED_USER })
    await openFeedPage({ page, slug: owner.personal.slug })
    await page.getByTestId('calendar-feed-reveal').click()
    await expect.poll(() => boxText(page)).toBe(state.url)

    await page.getByTestId('user-menu').click()
    await page.getByRole('menuitem', { name: 'Log out' }).click()
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 })

    await signIn({ page, user: CALENDAR_FEED_PEER_USER })
    await openFeedPage({ page, slug: peer.personal.slug })
    await expect(createButton(page)).toBeVisible()
    await expect(linkBox(page)).toHaveCount(0)
    expect(await page.content()).not.toContain(token)
    expect(await storageDump(page)).not.toContain('tvc_')
  })

  test('T-162 no raw translation key shows on the page in any of the five languages', async ({ page }) => {
    await turnOnFeed(owner)
    await signIn({ page, user: CALENDAR_FEED_USER })

    for (const locale of ['en', 'ru', 'de', 'es', 'pt-BR']) {
      await page.evaluate((args) => localStorage.setItem(args.key, args.locale), { key: LOCALE_KEY, locale })
      await openFeedPage({ page, slug: owner.personal.slug })
      await expect(linkBox(page)).toBeVisible()
      await expect(page.getByText(/calendarFeed\./)).toHaveCount(0)
    }
  })
})

test.describe('Calendar feed texts and helpers (no browser)', () => {
  test('T-161 every locale has the same calendarFeed keys, all filled, and the sign-out-all text mentions the link', () => {
    const reference = keyPaths(feedTree('en')).sort()
    expect(reference.length).toBeGreaterThan(0)
    for (const key of ['secretWarning', 'turnOffConfirm', 'regenerateConfirm', 'turnedOffBy', 'urlUnavailable', 'encryptionUnavailable']) {
      expect(reference).toContain(key)
    }

    for (const locale of Object.keys(LOCALES)) {
      expect(keyPaths(feedTree(locale)).sort(), locale).toEqual(reference)
      for (const value of leafValues(feedTree(locale))) {
        expect(typeof value, locale).toBe('string')
        expect((value as string).trim().length, locale).toBeGreaterThan(0)
      }
      const sessions = (LOCALES[locale] as { sessions: { deleteAllConfirm: string } }).sessions
      expect(sessions.deleteAllConfirm, locale).not.toBe(DELETE_ALL_CONFIRM_BEFORE[locale])
      expect(sessions.deleteAllConfirm.trim().length, locale).toBeGreaterThan(0)
    }
  })

  test('T-163 isPrivateFeedHost tells local hosts from public ones', () => {
    for (const host of ['localhost', '127.0.0.5', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', 'nas.local', '[::1]', 'taskview']) {
      expect(isPrivateFeedHost(host), host).toBe(true)
    }
    for (const host of ['172.15.0.1', '172.32.0.1', 'api.taskview.tech', '8.8.8.8']) {
      expect(isPrivateFeedHost(host), host).toBe(false)
    }
  })

  test('T-163 webcalUrl swaps the scheme and maskFeedUrl hides the token', () => {
    expect(webcalUrl('https://x/a.ics')).toBe('webcal://x/a.ics')
    expect(webcalUrl('http://x/a.ics')).toBe('webcal://x/a.ics')

    const token = `tvc_${'0123456789abcdef'.repeat(4)}`
    const url = `https://tasks.example.com/module/calendar-feed/ics/${token}.ics`
    const masked = maskFeedUrl(url)
    expect(masked.startsWith('tasks.example.com')).toBe(true)
    expect(masked).toContain('…')
    expect(masked).toContain(token.slice(-4))
    expect(masked).not.toContain('tvc_')
    expect(masked).not.toContain(token.slice(4, 60))
  })
})
