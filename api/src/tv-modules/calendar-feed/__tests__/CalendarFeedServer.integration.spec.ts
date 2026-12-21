import axios from 'axios'
import { randomBytes } from 'crypto'
import { inArray } from 'drizzle-orm'
import type http from 'http'
import { CollaborationUsersSchema, UsersSchema } from 'taskview-db-schemas'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest'
import App from '../../../App'
import { Database } from '../../../modules/db'
import AuthModel from '../../auth/AuthModel'
import { GoalsRepository } from '../../goals/GoalsRepository'
import { CalendarFeedManager } from '../CalendarFeedManager'
import { CalendarFeedRepository } from '../CalendarFeedRepository'
import type {
  CalendarFeedServerSpecFeedRow,
  CalendarFeedServerSpecResetArgs,
  CalendarFeedServerSpecTask,
  CalendarFeedServerSpecTaskArgs,
  CalendarFeedServerSpecUser,
} from './CalendarFeedServer.integration.spec.types'

// Server-side states neither docker stack can produce: ENCRYPTION_KEY missing, wrong or rotated, APP_URL unset,
// the owner lookup failing, and the turn-off hook failing. One app; every case stubs its env and restores it.

const PORT = 1875
const BASE = `http://localhost:${PORT}`
const PASSWORD = 'user1!#Q'
const KEY_1 = 'ab'.repeat(32)
const KEY_2 = 'cd'.repeat(32)
const DEFAULT_EMAIL = 'test@mail.dest'

const api = axios.create({ baseURL: BASE, validateStatus: () => true, timeout: 5000 })
const emails: string[] = []
const goals: { goalId: number, headers: Record<string, string> }[] = []
let server: http.Server
const spies: MockInstance[] = []
let seq = 0

async function freshUser(): Promise<CalendarFeedServerSpecUser> {
  const email = `cf-srv-${Date.now()}-${seq++}@mail.dest`
  emails.push(email)
  expect((await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD })).status).toBe(200)
  const user = await new AuthModel().getUserByLogin(email, true)
  if (!user) throw new Error('registered user not found')
  await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`)
  const login = await api.post('/module/auth/login', { login: email, password: PASSWORD })
  expect(login.status).toBe(200)
  return { id: user.id, email, login: user.login, headers: { Authorization: `Bearer ${login.data.access}` } }
}

async function feedRow(userId: number): Promise<CalendarFeedServerSpecFeedRow | undefined> {
  const result = await Database.getInstance().query<CalendarFeedServerSpecFeedRow>(
    'SELECT token_hash, token_encrypted, token_created_at FROM tv_auth.calendar_feeds WHERE user_id = $1',
    [userId],
  )
  return result?.rows[0]
}

async function createFeed(user: CalendarFeedServerSpecUser): Promise<string> {
  const created = await api.post('/module/calendar-feed', { locale: 'en' }, { headers: user.headers })
  expect(created.status).toBe(200)
  expect(created.data.response.url).toMatch(/\/module\/calendar-feed\/ics\/tvc_[0-9a-f]{64}\.ics$/)
  return new URL(created.data.response.url).pathname
}

async function datedTask(args: CalendarFeedServerSpecTaskArgs): Promise<CalendarFeedServerSpecTask> {
  const goal = await api.post('/module/goals', { name: `cf-srv-${Date.now()}` }, { headers: args.user.headers })
  expect(goal.status).toBe(200)
  const goalId: number = goal.data.response.id ?? goal.data.response.goal?.id
  goals.push({ goalId, headers: args.user.headers })
  const task = await api.post('/module/tasks', { goalId, description: 'Server spec task', endDate: args.endDate }, { headers: args.user.headers })
  expect(task.status).toBe(200)
  return { goalId, taskId: task.data.response.id }
}

function unfold(body: string): string[] {
  return body.split('\r\n').reduce<string[]>((lines, line) => {
    if (line.startsWith(' ') && lines.length > 0) lines[lines.length - 1] += line.slice(1)
    else if (line !== '') lines.push(line)
    return lines
  }, [])
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

describe('calendar feed server states (integration)', { timeout: 20_000 }, () => {
  vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
  }))
  vi.mock('../../../core/Email', () => ({
    Email: { send: vi.fn().mockResolvedValue(true) },
  }))

  beforeAll(() => {
    server = new App(PORT).listen()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const spy of spies.splice(0)) spy.mockRestore()
  })

  afterAll(async () => {
    for (const goal of goals) await api.delete('/module/goals', { headers: goal.headers, data: { goalId: goal.goalId } })
    server?.close()
    const db = Database.getInstance().dbDrizzle
    if (emails.length > 0) {
      await db.delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails))
      await db.delete(UsersSchema).where(inArray(UsersSchema.email, emails))
    }
  })

  describe('ENCRYPTION_KEY (AC-24)', () => {
    it('T-51 without a key, create answers 503 encryption_not_configured and stores no token', async () => {
      const user = await freshUser()
      vi.stubEnv('ENCRYPTION_KEY', '')

      const created = await api.post('/module/calendar-feed', { locale: 'en' }, { headers: user.headers })

      expect(created.status).toBe(503)
      expect(created.data).toBe('encryption_not_configured')
      const row = await feedRow(user.id)
      expect(row?.token_hash ?? null).toBeNull()
      expect(row?.token_encrypted ?? null).toBeNull()
    })

    it.each([
      ['64 characters that are not hex', 'zz'.repeat(32)],
      ['63 hex', 'a'.repeat(63)],
      ['unset', undefined],
    ])('T-52 with a key that is %s, create answers 503 and never 500', async (_case, key) => {
      const user = await freshUser()
      vi.stubEnv('ENCRYPTION_KEY', key)

      const created = await api.post('/module/calendar-feed', { locale: 'en' }, { headers: user.headers })

      expect(created.status).toBe(503)
      expect(created.data).toBe('encryption_not_configured')
      expect((await feedRow(user.id))?.token_hash ?? null).toBeNull()
    })

    it('T-53 a feed made before the key went away keeps serving, cannot be regenerated, and shows no URL', async () => {
      const user = await freshUser()
      const feedPath = await createFeed(user)
      const before = await feedRow(user.id)
      vi.stubEnv('ENCRYPTION_KEY', '')

      const regenerated = await api.post('/module/calendar-feed/regenerate', {}, { headers: user.headers })
      expect(regenerated.status).toBe(503)
      expect(regenerated.data).toBe('encryption_not_configured')
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)

      expect((await api.get(feedPath)).status).toBe(200)

      const state = await api.get('/module/calendar-feed', { headers: user.headers })
      expect(state.status).toBe(200)
      expect(state.data.response).toMatchObject({ enabled: true, url: null })
    })

    it('T-54 after the key changes the old link cannot be shown; regenerate makes a new one and kills the old (AC-22)', async () => {
      vi.stubEnv('ENCRYPTION_KEY', KEY_1)
      const user = await freshUser()
      const oldPath = await createFeed(user)
      vi.stubEnv('ENCRYPTION_KEY', KEY_2)

      const shown = await api.get('/module/calendar-feed', { headers: user.headers })
      expect(shown.status).toBe(200)
      expect(shown.data.response).toMatchObject({ enabled: true, url: null })

      const regenerated = await api.post('/module/calendar-feed/regenerate', {}, { headers: user.headers })
      expect(regenerated.status).toBe(200)
      const newUrl: string = regenerated.data.response.url
      expect(newUrl).toMatch(/\/module\/calendar-feed\/ics\/tvc_[0-9a-f]{64}\.ics$/)
      expect(new URL(newUrl).pathname).not.toBe(oldPath)

      expect((await api.get(oldPath)).status).toBe(404)
      expect((await api.get(new URL(newUrl).pathname)).status).toBe(200)
      const after = await api.get('/module/calendar-feed', { headers: user.headers })
      expect(after.data.response.url).toBe(newUrl)
    })
  })

  describe('APP_URL (SEC-20)', () => {
    it('T-55 without APP_URL the event keeps everything but the link', async () => {
      const user = await freshUser()
      const feedPath = await createFeed(user)
      expect((await api.patch('/module/calendar-feed', { scope: 'visible' }, { headers: user.headers })).status).toBe(200)
      const { taskId } = await datedTask({ user, endDate: today() })
      vi.stubEnv('APP_URL', '')

      const feed = await api.get(feedPath, { responseType: 'text' })

      expect(feed.status).toBe(200)
      const lines = unfold(feed.data as string)
      expect(lines).toContain(`UID:task-${taskId}@taskview`)
      expect(lines).toContain('SUMMARY:Server spec task')
      expect(lines.some((line) => line.startsWith('DESCRIPTION:Project: '))).toBe(true)
      expect(lines.some((line) => line.startsWith('URL:') || line.startsWith('URL;'))).toBe(false)
      expect(feed.data as string).not.toContain('Open in TaskView')
    })
  })

  describe('owner lookup failures (R4, SEC-11)', () => {
    it('T-56 a lookup that throws answers a plain 500, never a 404 a calendar app would read as a dead link, and no stack trace', async () => {
      spies.push(vi.spyOn(CalendarFeedRepository.prototype, 'findOwnerByTokenHash').mockRejectedValue(new Error('connection terminated unexpectedly')))

      const feed = await api.get(`/module/calendar-feed/ics/tvc_${randomBytes(32).toString('hex')}.ics`, { responseType: 'text' })

      expect(feed.status).toBe(500)
      expect(feed.data).toBe('Internal Server Error')
      expect(feed.headers['content-type']).toBe('text/plain; charset=utf-8')
      expect(feed.headers['cache-control']).toBe('private, no-store')
      expect(String(feed.data)).not.toContain('connection terminated')
      expect(String(feed.data)).not.toMatch(/\bat \S+ \(/)
    })

    it('T-56 a lookup that finds nothing (what callWithCatch returns on a DB error) answers 404 for a live feed', async () => {
      const user = await freshUser()
      const feedPath = await createFeed(user)
      const lookup = vi.spyOn(CalendarFeedRepository.prototype, 'findOwnerByTokenHash').mockResolvedValue(null)
      spies.push(lookup)

      const feed = await api.get(feedPath, { responseType: 'text' })

      expect(lookup).toHaveBeenCalled()
      expect(feed.status).toBe(404)
      expect(feed.data).toBe('Not found')
    })
  })

  describe('accessible-projects lookup failures (review round 1)', () => {
    it.each([
      ['own projects', 'fetchOwnGoalIds'],
      ['shared projects', 'fetchSharedGoals'],
    ] as const)('T-164 a DB failure while reading the %s answers 500, never a 200 with fewer events', async (_case, method) => {
      const user = await freshUser()
      const feedPath = await createFeed(user)
      expect((await api.patch('/module/calendar-feed', { scope: 'visible' }, { headers: user.headers })).status).toBe(200)
      const { taskId } = await datedTask({ user, endDate: today() })
      const healthy = await api.get(feedPath, { responseType: 'text' })
      expect(healthy.status).toBe(200)
      expect(unfold(healthy.data as string).some((line) => line.startsWith(`UID:task-${taskId}@`))).toBe(true)

      const failing = vi.spyOn(GoalsRepository.prototype, method).mockRejectedValue(new Error('connection terminated unexpectedly'))
      spies.push(failing)

      const feed = await api.get(feedPath, { responseType: 'text' })

      expect(failing).toHaveBeenCalled()
      expect(feed.status).toBe(500)
      expect(feed.data).toBe('Internal Server Error')
      expect(feed.headers['content-type']).toBe('text/plain; charset=utf-8')
      expect(String(feed.data)).not.toContain('BEGIN:VCALENDAR')
      expect(String(feed.data)).not.toContain('connection terminated')
    })
  })

  describe('turn-off hooks (SEC-28, plan §2.8)', () => {
    function failTurnOff(): MockInstance {
      const turnOff = vi.spyOn(CalendarFeedManager.prototype, 'turnOff').mockRejectedValue(new Error('db down'))
      spies.push(turnOff)
      return turnOff
    }

    async function signIn(args: CalendarFeedServerSpecResetArgs): Promise<number> {
      return (await api.post('/module/auth/login', { login: args.user.email, password: args.password })).status
    }

    async function storedCode(userId: number): Promise<string | null> {
      const row = await Database.getInstance().query<{ remind_password_code: string | null }>(
        'SELECT remind_password_code FROM tv_auth.users WHERE id = $1',
        [userId],
      )
      return row?.rows[0]?.remind_password_code ?? null
    }

    async function sessionCount(user: CalendarFeedServerSpecUser): Promise<number> {
      const list = await api.get('/module/sessions', { headers: user.headers })
      expect(list.status).toBe(200)
      return (list.data.response as unknown[]).length
    }

    async function secondSession(user: CalendarFeedServerSpecUser): Promise<CalendarFeedServerSpecUser> {
      const login = await api.post('/module/auth/login', { login: user.email, password: PASSWORD })
      expect(login.status).toBe(200)
      return { ...user, headers: { Authorization: `Bearer ${login.data.access}` } }
    }

    // The real default account (test@mail.dest) is shared by parallel specs, so a fresh user stands in for it:
    // its row reads as the default e-mail, and the credential write targets its own rows only.
    function actAsDefaultUser(user: CalendarFeedServerSpecUser) {
      const realGet = AuthModel.prototype.getUserByLogin
      const realUpdate = AuthModel.prototype.updateUserCredentials
      spies.push(
        vi.spyOn(AuthModel.prototype, 'getUserByLogin').mockImplementation(async function (this: AuthModel, login, isEmail = false) {
          const row = await realGet.call(this, login, isEmail)
          return row && isEmail && row.id === user.id ? { ...row, email: DEFAULT_EMAIL } : row
        }),
        vi.spyOn(AuthModel.prototype, 'updateUserCredentials').mockImplementation(function (this: AuthModel, args) {
          return realUpdate.call(this, { ...args, oldEmail: user.email })
        }),
      )
    }

    async function storedCredentials(userId: number) {
      const row = await Database.getInstance().query<{ login: string, email: string, password: string }>(
        'SELECT login, email, password FROM tv_auth.users WHERE id = $1',
        [userId],
      )
      return row?.rows[0]
    }

    function restoreSpies() {
      for (const spy of spies.splice(0)) spy.mockRestore()
    }

    it('T-166 changing the default credentials turns the feed off: the old link answers 404', async () => {
      const user = await freshUser()
      const feedPath = await createFeed(user)
      expect((await api.get(feedPath)).status).toBe(200)
      const login = `cfdef${Date.now()}`
      const email = `${login}@mail.dest`
      emails.push(email)
      actAsDefaultUser(user)

      const changed = await api.post(
        '/module/auth/credentials/change',
        { currentPassword: PASSWORD, login, email, password: 'newcred1!#Q', passwordRepeat: 'newcred1!#Q' },
        { headers: user.headers },
      )
      restoreSpies()

      expect(changed.status).toBe(200)
      expect((await api.get(feedPath)).status).toBe(404)
      expect((await feedRow(user.id))?.token_hash ?? null).toBeNull()
      expect((await storedCredentials(user.id))?.email).toBe(email)
    })

    it('T-166 changing the default credentials with a failing turn-off answers 500 and changes nothing', async () => {
      const user = await freshUser()
      await createFeed(user)
      const other = await secondSession(user)
      const before = await feedRow(user.id)
      const credentials = await storedCredentials(user.id)
      const sessionsBefore = await sessionCount(user)
      const login = `cfdef${Date.now()}x`
      actAsDefaultUser(user)
      const turnOff = failTurnOff()

      const changed = await api.post(
        '/module/auth/credentials/change',
        { currentPassword: PASSWORD, login, email: `${login}@mail.dest`, password: 'newcred2!#Q', passwordRepeat: 'newcred2!#Q' },
        { headers: user.headers },
      )
      const turnOffCalls = [...turnOff.mock.calls]
      restoreSpies()

      expect(changed.status).toBe(500)
      expect(turnOffCalls).toEqual([[user.id]])
      expect(await storedCredentials(user.id)).toEqual(credentials)
      expect(await sessionCount(user)).toBe(sessionsBefore)
      expect((await api.get('/module/sessions', { headers: other.headers })).status).toBe(200)
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)
      expect(await signIn({ user, password: PASSWORD })).toBe(200)
      expect((await api.post('/module/auth/login', { login: `${login}@mail.dest`, password: 'newcred2!#Q' })).status).not.toBe(200)
    })

    it('T-57 ending all other sessions with a failing turn-off answers 500 and ends no session', async () => {
      const user = await freshUser()
      await createFeed(user)
      const other = await secondSession(user)
      const before = await feedRow(user.id)
      const sessionsBefore = await sessionCount(user)
      const turnOff = failTurnOff()

      const endAll = await api.delete('/module/sessions/all', { headers: user.headers })

      expect(endAll.status).toBe(500)
      expect(turnOff).toHaveBeenCalledWith(user.id)
      expect(await sessionCount(user)).toBe(sessionsBefore)
      expect((await api.get('/module/sessions', { headers: other.headers })).status).toBe(200)
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)
    })

    it('T-57 a password reset with a failing turn-off answers 500 and changes nothing; the same code then works', async () => {
      const user = await freshUser()
      await createFeed(user)
      const other = await secondSession(user)
      expect((await api.post('/module/auth/email/recovery', { email: user.email })).status).toBe(200)
      const code = await storedCode(user.id)
      expect(code).toBeTruthy()
      const before = await feedRow(user.id)
      const sessionsBefore = await sessionCount(user)
      const turnOff = failTurnOff()
      const body = { login: user.login, code, password: 'reset2!#Q', passwordRepeat: 'reset2!#Q' }

      const failed = await api.post('/module/auth/password/reset', body)

      expect(failed.status).toBe(500)
      expect(turnOff).toHaveBeenCalledWith(user.id)
      expect(await storedCode(user.id)).toBe(code)
      expect(await sessionCount(user)).toBe(sessionsBefore)
      expect((await api.get('/module/sessions', { headers: other.headers })).status).toBe(200)
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)
      expect(await signIn({ user, password: 'reset2!#Q' })).not.toBe(200)
      expect(await signIn({ user, password: PASSWORD })).toBe(200)

      turnOff.mockRestore()
      const retried = await api.post('/module/auth/password/reset', body)

      expect(retried.status).toBe(200)
      expect((await feedRow(user.id))?.token_hash ?? null).toBeNull()
      expect(await signIn({ user, password: 'reset2!#Q' })).toBe(200)
    })

    it('T-57 an own password change by code with a failing turn-off answers 500 and keeps password and code; the same code then works', async () => {
      vi.stubEnv('PASSWORD_CHANGE_CONFIRMATION', 'email')
      const user = await freshUser()
      await createFeed(user)
      expect((await api.post('/module/auth/password/change/code', {}, { headers: user.headers })).status).toBe(200)
      const code = await storedCode(user.id)
      expect(code).toBeTruthy()
      const before = await feedRow(user.id)
      const turnOff = failTurnOff()
      const body = { code, password: 'change2!#Q', passwordRepeat: 'change2!#Q' }

      const failed = await api.post('/module/auth/password/change', body, { headers: user.headers })

      expect(failed.status).toBe(500)
      expect(turnOff).toHaveBeenCalledWith(user.id)
      expect(await storedCode(user.id)).toBe(code)
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)
      expect(await signIn({ user, password: 'change2!#Q' })).not.toBe(200)
      expect(await signIn({ user, password: PASSWORD })).toBe(200)

      turnOff.mockRestore()
      const retried = await api.post('/module/auth/password/change', body, { headers: user.headers })

      expect(retried.status).toBe(200)
      expect((await feedRow(user.id))?.token_hash ?? null).toBeNull()
      expect(await signIn({ user, password: 'change2!#Q' })).toBe(200)
    })

    it('T-57 an own password change by current password with a failing turn-off answers 500 and keeps the password', async () => {
      vi.stubEnv('PASSWORD_CHANGE_CONFIRMATION', 'password')
      const user = await freshUser()
      await createFeed(user)
      const before = await feedRow(user.id)
      const turnOff = failTurnOff()
      const body = { currentPassword: PASSWORD, password: 'change3!#Q', passwordRepeat: 'change3!#Q' }

      const failed = await api.post('/module/auth/password/change', body, { headers: user.headers })

      expect(failed.status).toBe(500)
      expect(turnOff).toHaveBeenCalledWith(user.id)
      expect((await feedRow(user.id))?.token_hash).toBe(before?.token_hash)
      expect(await signIn({ user, password: 'change3!#Q' })).not.toBe(200)
      expect(await signIn({ user, password: PASSWORD })).toBe(200)

      turnOff.mockRestore()
      const retried = await api.post('/module/auth/password/change', body, { headers: user.headers })

      expect(retried.status).toBe(200)
      expect((await feedRow(user.id))?.token_hash ?? null).toBeNull()
      expect(await signIn({ user, password: 'change3!#Q' })).toBe(200)
    })
  })
})
