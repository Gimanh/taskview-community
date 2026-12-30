import axios from 'axios'
import { eq, inArray, sql } from 'drizzle-orm'
import type http from 'http'
import {
  CollaborationUsersSchema,
  OrganizationsSchema,
  UsersSchema,
  WorkTimeBreaksSchema,
  WorkTimeSessionsSchema,
} from 'taskview-db-schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import App from '../../../App'
import { Database } from '../../../modules/db'
import AuthModel from '../../auth/AuthModel'
import { WorkTimeEditPolicy } from '../WorkTimeEditPolicy'
import { WorkTimeRepository } from '../WorkTimeRepository'
import type { WorkTimeSpecSessionArgs, WorkTimeSpecTokenArgs, WorkTimeSpecUser } from './WorkTime.integration.spec.types'

const PORT = 1876
const PASSWORD = 'user1!#Q'
const api = axios.create({ baseURL: `http://localhost:${PORT}`, validateStatus: () => true, timeout: 10000 })
const emails: string[] = []
const orgIds: number[] = []
let server: http.Server
let seq = 0

let owner: WorkTimeSpecUser
let member: WorkTimeSpecUser
let outsider: WorkTimeSpecUser
let orgId: number
let secondOrgId: number

async function freshUser(): Promise<WorkTimeSpecUser> {
  const email = `wt-${Date.now()}-${seq++}@mail.dest`
  emails.push(email)
  expect((await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD })).status).toBe(200)
  const user = await new AuthModel().getUserByLogin(email, true)
  if (!user) throw new Error('registered user not found')
  await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`)
  const login = await api.post('/module/auth/login', { login: email, password: PASSWORD })
  expect(login.status).toBe(200)
  return { id: user.id, email, headers: { Authorization: `Bearer ${login.data.access}` } }
}

async function issueToken(args: WorkTimeSpecTokenArgs): Promise<WorkTimeSpecUser> {
  const created = await api.post(
    '/module/api-tokens',
    { name: `wt-${Date.now()}-${seq++}`, allowedPermissions: args.permissions },
    { headers: args.user.headers },
  )
  expect(created.status).toBe(200)
  return { ...args.user, headers: { Authorization: `Bearer ${created.data.response.token}` } }
}

async function createOrg(user: WorkTimeSpecUser, members: WorkTimeSpecUser[]): Promise<number> {
  const created = await api.post('/module/organizations', { name: `wt-org-${Date.now()}-${seq++}` }, { headers: user.headers })
  expect(created.status).toBe(200)
  const id: number = created.data.response.id
  orgIds.push(id)
  for (const added of members) {
    const res = await api.post('/module/organizations/members', { organizationId: id, email: added.email, role: 'member' }, { headers: user.headers })
    expect(res.status).toBe(200)
  }
  return id
}

const url = (organizationId: number, path: string) => `/module/work-time/orgs/${organizationId}${path}`

async function enable(organizationId: number, enabled = true) {
  const res = await api.patch(url(organizationId, '/settings'), { enabled }, { headers: owner.headers })
  expect(res.status).toBe(200)
}

async function createSession(args: WorkTimeSpecSessionArgs) {
  return api.post(
    url(args.organizationId, '/sessions'),
    { startedAt: args.startedAt, endedAt: args.endedAt, note: args.note, breaks: args.breaks },
    { headers: args.user.headers },
  )
}

async function clearSessions(user: WorkTimeSpecUser) {
  await Database.getInstance().dbDrizzle.delete(WorkTimeSessionsSchema).where(eq(WorkTimeSessionsSchema.userId, user.id))
}

describe('work time', () => {
  beforeAll(async () => {
    server = new App(PORT).listen()
    owner = await freshUser()
    member = await freshUser()
    outsider = await freshUser()
    orgId = await createOrg(owner, [member])
    secondOrgId = await createOrg(owner, [member])
  })

  afterAll(async () => {
    const db = Database.getInstance().dbDrizzle
    if (orgIds.length > 0) await db.delete(OrganizationsSchema).where(inArray(OrganizationsSchema.id, orgIds))
    if (emails.length > 0) {
      await db.delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails))
      await db.delete(UsersSchema).where(inArray(UsersSchema.email, emails))
    }
    server?.close()
  })

  describe('settings and access', () => {
    it('is off by default and only an admin turns it on', async () => {
      const initial = await api.get(url(orgId, '/settings'), { headers: member.headers })
      expect(initial.status).toBe(200)
      expect(initial.data.response).toEqual({ organizationId: orgId, enabled: false })

      expect((await api.patch(url(orgId, '/settings'), { enabled: true }, { headers: member.headers })).status).toBe(403)
      expect((await api.patch(url(orgId, '/settings'), { enabled: 'yes' }, { headers: owner.headers })).status).toBe(400)

      await enable(orgId)
      const after = await api.get(url(orgId, '/settings'), { headers: member.headers })
      expect(after.data.response.enabled).toBe(true)
    })

    it('refuses people outside the organization', async () => {
      expect((await api.get(url(orgId, '/settings'), { headers: outsider.headers })).status).toBe(403)
      expect((await api.get(url(orgId, '/status'), { headers: outsider.headers })).status).toBe(403)
      expect((await api.post(url(orgId, '/clock-in'), {}, { headers: outsider.headers })).status).toBe(403)
    })

    it('lets an API token record and read its owner\'s working time', async () => {
      await enable(orgId)
      await clearSessions(member)
      const token = await issueToken({ user: member, permissions: ['task_can_view'] })
      expect((await api.get(url(orgId, '/status'), { headers: token.headers })).status).toBe(200)
      expect((await api.post(url(orgId, '/clock-in'), {}, { headers: token.headers })).status).toBe(200)
      expect((await api.post(url(orgId, '/clock-out'), {}, { headers: token.headers })).status).toBe(200)
      const month = await api.get(url(orgId, '/month'), { headers: token.headers, params: { month: '2026-10', timezone: 'UTC' } })
      expect(month.status).toBe(200)

      const outsiderToken = await issueToken({ user: outsider, permissions: [] })
      expect((await api.get(url(orgId, '/status'), { headers: outsiderToken.headers })).status).toBe(403)
    })

    it('lets a token change the setting only for an admin and with org_can_manage', async () => {
      const memberToken = await issueToken({ user: member, permissions: [] })
      expect((await api.patch(url(orgId, '/settings'), { enabled: true }, { headers: memberToken.headers })).status).toBe(403)
      const ownerRestricted = await issueToken({ user: owner, permissions: ['task_can_view'] })
      expect((await api.patch(url(orgId, '/settings'), { enabled: true }, { headers: ownerRestricted.headers })).status).toBe(403)
      const ownerAdmin = await issueToken({ user: owner, permissions: ['org_can_manage'] })
      expect((await api.patch(url(orgId, '/settings'), { enabled: true }, { headers: ownerAdmin.headers })).status).toBe(200)
    })

    it('lets every write through while it is on and none while it is off, in the browser and with an API token', async () => {
      const toggledOrgId = await createOrg(owner, [member])
      const token = await issueToken({ user: member, permissions: [] })
      const actors = [{ name: 'browser', headers: member.headers }, { name: 'token', headers: token.headers }]

      for (const [index, actor] of actors.entries()) {
        const headers = actor.headers
        const day = `2026-09-${String(10 + index).padStart(2, '0')}`
        await enable(toggledOrgId)
        expect((await api.post(url(toggledOrgId, '/clock-in'), {}, { headers })).status, actor.name).toBe(200)
        expect((await api.post(url(toggledOrgId, '/break/start'), {}, { headers })).status, actor.name).toBe(200)
        expect((await api.post(url(toggledOrgId, '/break/end'), {}, { headers })).status, actor.name).toBe(200)
        expect((await api.post(url(toggledOrgId, '/clock-out'), {}, { headers })).status, actor.name).toBe(200)
        const created = await api.post(url(toggledOrgId, '/sessions'), { startedAt: `${day}T08:00:00Z`, endedAt: `${day}T12:00:00Z` }, { headers })
        expect(created.status, actor.name).toBe(200)
        const sessionId: number = created.data.response.id
        expect((await api.patch(url(toggledOrgId, `/sessions/${sessionId}`), { note: 'on' }, { headers })).status, actor.name).toBe(200)
        expect((await api.post(url(toggledOrgId, '/clock-in'), {}, { headers })).status, actor.name).toBe(200)

        await enable(toggledOrgId, false)
        const refused = [
          await api.post(url(toggledOrgId, '/clock-in'), {}, { headers }),
          await api.post(url(toggledOrgId, '/break/start'), {}, { headers }),
          await api.post(url(toggledOrgId, '/break/end'), {}, { headers }),
          await api.post(url(toggledOrgId, '/clock-out'), {}, { headers }),
          await api.post(url(toggledOrgId, '/sessions'), { startedAt: `${day}T13:00:00Z`, endedAt: `${day}T14:00:00Z` }, { headers }),
          await api.patch(url(toggledOrgId, `/sessions/${sessionId}`), { note: 'off' }, { headers }),
          await api.delete(url(toggledOrgId, `/sessions/${sessionId}`), { headers }),
        ]
        expect(refused.map((res) => [res.status, res.data.code]), actor.name).toEqual(Array(7).fill([403, 'disabled']))

        const range = { from: `${day}T00:00:00Z`, to: `${day}T23:59:59Z` }
        const sessions = await api.get(url(toggledOrgId, '/sessions'), { headers, params: range })
        expect(sessions.status, actor.name).toBe(200)
        expect(sessions.data.response.find((item: { id: number }) => item.id === sessionId)?.note, actor.name).toBe('on')
        expect((await api.get(url(toggledOrgId, '/status'), { headers })).data.response.enabled, actor.name).toBe(false)
        expect((await api.get(url(toggledOrgId, '/month'), { headers, params: { month: '2026-09', timezone: 'UTC' } })).status, actor.name).toBe(200)
        expect((await api.get(url(toggledOrgId, '/export.csv'), { headers, params: { month: '2026-09', timezone: 'UTC' } })).status, actor.name).toBe(200)

        await enable(toggledOrgId)
        expect((await api.get(url(toggledOrgId, '/status'), { headers })).data.response.state, actor.name).toBe('off')
      }
    })

    it('stops every running session and break of the organization when it is turned off', async () => {
      const stopOrgId = await createOrg(owner, [member])
      await enable(stopOrgId)
      expect((await api.post(url(stopOrgId, '/clock-in'), {}, { headers: owner.headers })).status).toBe(200)
      expect((await api.post(url(stopOrgId, '/clock-in'), {}, { headers: member.headers })).status).toBe(200)
      expect((await api.post(url(stopOrgId, '/break/start'), {}, { headers: member.headers })).status).toBe(200)
      expect((await api.post(url(orgId, '/clock-in'), {}, { headers: owner.headers })).status).toBe(200)

      const turnedOff = await api.patch(url(stopOrgId, '/settings'), { enabled: false }, { headers: owner.headers })
      expect(turnedOff.data.response).toEqual({ organizationId: stopOrgId, enabled: false })

      const db = Database.getInstance().dbDrizzle
      const stopped = await db.select().from(WorkTimeSessionsSchema).where(eq(WorkTimeSessionsSchema.organizationId, stopOrgId))
      expect(stopped).toHaveLength(2)
      for (const session of stopped) {
        expect(session.endedAt).not.toBeNull()
        expect(session.autoStopped).toBe(true)
      }
      const pauses = await db.select().from(WorkTimeBreaksSchema).where(inArray(WorkTimeBreaksSchema.sessionId, stopped.map((item) => item.id)))
      expect(pauses).toHaveLength(1)
      expect(pauses[0].endedAt).not.toBeNull()

      for (const user of [owner, member]) {
        expect((await api.get(url(stopOrgId, '/status'), { headers: user.headers })).data.response).toEqual({ enabled: false, state: 'off', session: null })
      }
      expect((await api.get(url(orgId, '/status'), { headers: owner.headers })).data.response.state).toBe('working')
      expect((await api.post(url(orgId, '/clock-out'), {}, { headers: owner.headers })).status).toBe(200)
    })

    it('refuses every change while it is off but keeps one\'s records readable', async () => {
      await enable(secondOrgId, false)
      const clockIn = await api.post(url(secondOrgId, '/clock-in'), {}, { headers: member.headers })
      expect(clockIn.status).toBe(403)
      expect(clockIn.data.code).toBe('disabled')
      const created = await createSession({
        user: member,
        organizationId: secondOrgId,
        startedAt: '2026-11-02T08:00:00Z',
        endedAt: '2026-11-02T10:00:00Z',
      })
      expect(created.status).toBe(403)

      const status = await api.get(url(secondOrgId, '/status'), { headers: member.headers })
      expect(status.data.response).toEqual({ enabled: false, state: 'off', session: null })
      const sessions = await api.get(url(secondOrgId, '/sessions'), {
        headers: member.headers,
        params: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      })
      expect(sessions.status).toBe(200)
      expect((await api.get(url(secondOrgId, '/month'), { headers: member.headers, params: { month: '2026-11', timezone: 'UTC' } })).status).toBe(200)
    })
  })

  describe('clock in, breaks and clock out', () => {
    it('moves through working, on break and off, refusing steps out of order', async () => {
      await clearSessions(member)
      const headers = { headers: member.headers }

      const clockIn = await api.post(url(orgId, '/clock-in'), {}, headers)
      expect(clockIn.status).toBe(200)
      expect(clockIn.data.response.state).toBe('working')
      expect(clockIn.data.response.session.source).toBe('clock')

      expect((await api.post(url(orgId, '/clock-in'), {}, headers)).data.code).toBe('already_working')
      expect((await api.post(url(orgId, '/break/end'), {}, headers)).data.code).toBe('not_on_break')

      const onBreak = await api.post(url(orgId, '/break/start'), {}, headers)
      expect(onBreak.data.response.state).toBe('on_break')
      expect((await api.post(url(orgId, '/break/start'), {}, headers)).data.code).toBe('already_on_break')

      const back = await api.post(url(orgId, '/break/end'), {}, headers)
      expect(back.data.response.state).toBe('working')

      const out = await api.post(url(orgId, '/clock-out'), {}, headers)
      expect(out.status).toBe(200)
      expect(out.data.response).toEqual({ enabled: true, state: 'off', session: null })
      expect((await api.post(url(orgId, '/clock-out'), {}, headers)).data.code).toBe('not_working')
      expect((await api.post(url(orgId, '/break/start'), {}, headers)).data.code).toBe('not_working')

      const sessions = await api.get(url(orgId, '/sessions'), {
        ...headers,
        params: { from: new Date(Date.now() - 3600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() },
      })
      expect(sessions.data.response).toHaveLength(1)
      const [session] = sessions.data.response
      expect(session.endedAt).not.toBeNull()
      expect(session.breaks).toHaveLength(1)
      expect(session.breaks[0].endedAt).not.toBeNull()
    })

    it('clock out also ends a running break', async () => {
      await clearSessions(member)
      const headers = { headers: member.headers }
      await api.post(url(orgId, '/clock-in'), {}, headers)
      await api.post(url(orgId, '/break/start'), {}, headers)
      expect((await api.post(url(orgId, '/clock-out'), {}, headers)).status).toBe(200)
      const breaks = await Database.getInstance().dbDrizzle
        .select({ endedAt: WorkTimeBreaksSchema.endedAt })
        .from(WorkTimeBreaksSchema)
        .innerJoin(WorkTimeSessionsSchema, eq(WorkTimeSessionsSchema.id, WorkTimeBreaksSchema.sessionId))
        .where(eq(WorkTimeSessionsSchema.userId, member.id))
      expect(breaks).toHaveLength(1)
      expect(breaks[0].endedAt).not.toBeNull()
    })

    it('opens one session when clock in is pressed several times at once', async () => {
      await clearSessions(member)
      const results = await Promise.all(Array.from({ length: 5 }, () => api.post(url(orgId, '/clock-in'), {}, { headers: member.headers })))
      expect(results.filter((res) => res.status === 200)).toHaveLength(1)
      expect(results.filter((res) => res.status === 409)).toHaveLength(4)
      await api.post(url(orgId, '/clock-out'), {}, { headers: member.headers })
    })

    it('keeps a running session per organization', async () => {
      await clearSessions(member)
      await enable(secondOrgId)
      expect((await api.post(url(orgId, '/clock-in'), {}, { headers: member.headers })).status).toBe(200)
      expect((await api.post(url(secondOrgId, '/clock-in'), {}, { headers: member.headers })).status).toBe(200)
      expect((await api.get(url(secondOrgId, '/status'), { headers: member.headers })).data.response.state).toBe('working')
      await api.post(url(orgId, '/clock-out'), {}, { headers: member.headers })
      await api.post(url(secondOrgId, '/clock-out'), {}, { headers: member.headers })
    })
  })

  describe('manual records', () => {
    it('creates a closed session with breaks and computes the worked time', async () => {
      await clearSessions(member)
      const res = await createSession({
        user: member,
        organizationId: orgId,
        startedAt: '2026-11-03T08:00:00Z',
        endedAt: '2026-11-03T16:30:00Z',
        note: '  planning  ',
        breaks: [{ startedAt: '2026-11-03T12:00:00Z', endedAt: '2026-11-03T12:30:00Z' }],
      })
      expect(res.status).toBe(200)
      expect(res.data.response).toMatchObject({ source: 'manual', note: 'planning', breakSeconds: 1800, workedSeconds: 8 * 3600 })
      expect(res.data.response.editedAt).not.toBeNull()
    })

    it('refuses invalid ranges, breaks outside the session and overlaps', async () => {
      const base = { user: member, organizationId: orgId }
      const inverted = await createSession({ ...base, startedAt: '2026-11-04T10:00:00Z', endedAt: '2026-11-04T09:00:00Z' })
      expect(inverted.status).toBe(400)
      const future = await createSession({ ...base, startedAt: new Date().toISOString(), endedAt: new Date(Date.now() + 3600_000).toISOString() })
      expect(future.status).toBe(400)
      const tooLong = await createSession({ ...base, startedAt: '2026-11-05T08:00:00Z', endedAt: '2026-11-06T09:00:00Z' })
      expect(tooLong.status).toBe(400)
      const breakOutside = await createSession({
        ...base,
        startedAt: '2026-11-07T08:00:00Z',
        endedAt: '2026-11-07T10:00:00Z',
        breaks: [{ startedAt: '2026-11-07T09:30:00Z', endedAt: '2026-11-07T10:30:00Z' }],
      })
      expect(breakOutside.status).toBe(400)
      const overlap = await createSession({ ...base, startedAt: '2026-11-03T16:00:00Z', endedAt: '2026-11-03T18:00:00Z' })
      expect(overlap.status).toBe(409)
      expect(overlap.data.code).toBe('overlap')
      const adjacent = await createSession({ ...base, startedAt: '2026-11-03T16:30:00Z', endedAt: '2026-11-03T18:00:00Z' })
      expect(adjacent.status).toBe(200)
    })

    it('refuses a manual session that overlaps the running one', async () => {
      await clearSessions(member)
      const running = await api.post(url(orgId, '/clock-in'), {}, { headers: member.headers })
      const startedAt = new Date(Date.now() - 2 * 3600_000).toISOString()
      await api.patch(url(orgId, `/sessions/${running.data.response.session.id}`), { startedAt }, { headers: member.headers })
      const res = await createSession({
        user: member,
        organizationId: orgId,
        startedAt: new Date(Date.now() - 3600_000).toISOString(),
        endedAt: new Date(Date.now() - 1800_000).toISOString(),
      })
      expect(res.status).toBe(409)
      expect(res.data.code).toBe('overlap')
      await api.post(url(orgId, '/clock-out'), {}, { headers: member.headers })
    })

    it('updates times, note and breaks of a closed session', async () => {
      await clearSessions(member)
      const created = await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-10T08:00:00Z', endedAt: '2026-11-10T12:00:00Z' })
      const id = created.data.response.id
      const updated = await api.patch(
        url(orgId, `/sessions/${id}`),
        { endedAt: '2026-11-10T13:00:00Z', note: null, breaks: [{ startedAt: '2026-11-10T10:00:00Z', endedAt: '2026-11-10T10:15:00Z' }] },
        { headers: member.headers },
      )
      expect(updated.status).toBe(200)
      expect(updated.data.response).toMatchObject({ endedAt: '2026-11-10T13:00:00.000Z', note: null, breakSeconds: 900 })

      const breakOutside = await api.patch(url(orgId, `/sessions/${id}`), { endedAt: '2026-11-10T10:05:00Z' }, { headers: member.headers })
      expect(breakOutside.status).toBe(400)
    })

    it('changes only the start and note of a running session', async () => {
      await clearSessions(member)
      const running = await api.post(url(orgId, '/clock-in'), {}, { headers: member.headers })
      const id = running.data.response.session.id
      const startedAt = new Date(Date.now() - 2 * 3600_000).toISOString()
      const moved = await api.patch(url(orgId, `/sessions/${id}`), { startedAt, note: 'came in early' }, { headers: member.headers })
      expect(moved.status).toBe(200)
      expect(moved.data.response).toMatchObject({ startedAt, endedAt: null, note: 'came in early' })
      const ended = await api.patch(url(orgId, `/sessions/${id}`), { endedAt: new Date().toISOString() }, { headers: member.headers })
      expect(ended.status).toBe(400)
      await api.post(url(orgId, '/clock-out'), {}, { headers: member.headers })
    })

    it('deletes a session', async () => {
      await clearSessions(member)
      const created = await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-11T08:00:00Z', endedAt: '2026-11-11T09:00:00Z' })
      const id = created.data.response.id
      expect((await api.delete(url(orgId, `/sessions/${id}`), { headers: member.headers })).status).toBe(200)
      expect((await api.delete(url(orgId, `/sessions/${id}`), { headers: member.headers })).status).toBe(404)
    })
  })

  describe('isolation', () => {
    it('never shows or changes another member\'s records', async () => {
      await clearSessions(member)
      await clearSessions(owner)
      const own = await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-12T08:00:00Z', endedAt: '2026-11-12T09:00:00Z' })
      const id = own.data.response.id

      const list = await api.get(url(orgId, '/sessions'), {
        headers: owner.headers,
        params: { from: '2026-11-12T00:00:00Z', to: '2026-11-13T00:00:00Z' },
      })
      expect(list.data.response).toEqual([])
      expect((await api.patch(url(orgId, `/sessions/${id}`), { note: 'x' }, { headers: owner.headers })).status).toBe(404)
      expect((await api.delete(url(orgId, `/sessions/${id}`), { headers: owner.headers })).status).toBe(404)
    })

    it('keeps the records of one organization out of another', async () => {
      await clearSessions(member)
      await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-13T08:00:00Z', endedAt: '2026-11-13T09:00:00Z' })
      const other = await api.get(url(secondOrgId, '/sessions'), {
        headers: member.headers,
        params: { from: '2026-11-13T00:00:00Z', to: '2026-11-14T00:00:00Z' },
      })
      expect(other.data.response).toEqual([])
      const month = await api.get(url(secondOrgId, '/month'), { headers: member.headers, params: { month: '2026-11', timezone: 'UTC' } })
      expect(month.data.response.workedSeconds).toBe(0)
    })
  })

  describe('month and export', () => {
    it('adds the month up per local day and exports it as CSV', async () => {
      await clearSessions(member)
      await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-15T07:00:00Z', endedAt: '2026-11-15T15:00:00Z' })
      await createSession({ user: member, organizationId: orgId, startedAt: '2026-11-30T23:30:00Z', endedAt: '2026-12-01T01:30:00Z', note: '=SUM(A1)' })

      const berlin = await api.get(url(orgId, '/month'), { headers: member.headers, params: { month: '2026-11', timezone: 'Europe/Berlin' } })
      expect(berlin.status).toBe(200)
      expect(berlin.data.response.workedSeconds).toBe(8 * 3600)
      expect(berlin.data.response.days).toHaveLength(30)
      const december = await api.get(url(orgId, '/month'), { headers: member.headers, params: { month: '2026-12', timezone: 'Europe/Berlin' } })
      expect(december.data.response.days[0]).toMatchObject({ day: '2026-12-01', sessionsCount: 1, workedSeconds: 2 * 3600 })

      const csv = await api.get(url(orgId, '/export.csv'), { headers: member.headers, params: { month: '2026-11', timezone: 'UTC' } })
      expect(csv.status).toBe(200)
      expect(csv.headers['content-type']).toContain('text/csv')
      expect(csv.headers['content-disposition']).toContain('work-time-2026-11.csv')
      const lines = String(csv.data).replace(/^﻿/, '').trim().split('\r\n')
      expect(lines).toEqual([
        'Date,Start,End,Break minutes,Worked minutes,Worked hours,Source,Note',
        '2026-11-15,07:00,15:00,0,480,8.00,manual,',
        "2026-11-30,23:30,01:30,0,120,2.00,manual,'=SUM(A1)",
      ])
    })

    it('validates the month and time zone', async () => {
      expect((await api.get(url(orgId, '/month'), { headers: member.headers, params: { month: '2026-13', timezone: 'UTC' } })).status).toBe(400)
      expect((await api.get(url(orgId, '/month'), { headers: member.headers, params: { month: '2026-11', timezone: 'Mars/Base' } })).status).toBe(400)
      expect((await api.get(url(orgId, '/sessions'), { headers: member.headers, params: { from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' } })).status).toBe(400)
    })
  })

  describe('extension points', () => {
    it('lets a registered edit check refuse a change', async () => {
      await clearSessions(owner)
      await enable(orgId)
      WorkTimeEditPolicy.register(async (args) => (args.userId === owner.id && args.startedAt < new Date('2026-10-01T00:00:00Z') ? 'period closed' : null))
      const locked = await createSession({ user: owner, organizationId: orgId, startedAt: '2026-09-10T08:00:00Z', endedAt: '2026-09-10T09:00:00Z' })
      expect(locked.status).toBe(409)
      expect(locked.data).toEqual({ code: 'locked', message: 'period closed' })
      const open = await createSession({ user: owner, organizationId: orgId, startedAt: '2026-10-10T08:00:00Z', endedAt: '2026-10-10T09:00:00Z' })
      expect(open.status).toBe(200)
    })

    it('closes sessions left running past the autostop hours at start plus the limit, trimming breaks', async () => {
      await clearSessions(member)
      await api.post(url(orgId, '/clock-in'), {}, { headers: member.headers })
      await api.post(url(orgId, '/break/start'), {}, { headers: member.headers })
      const db = Database.getInstance().dbDrizzle
      const [running] = await db.select().from(WorkTimeSessionsSchema).where(eq(WorkTimeSessionsSchema.userId, member.id))
      const startedAt = new Date(Date.now() - 30 * 3_600_000)
      const cutoff = new Date(startedAt.getTime() + 24 * 3_600_000)
      await db.update(WorkTimeSessionsSchema).set({ startedAt }).where(eq(WorkTimeSessionsSchema.id, running.id))
      await db.update(WorkTimeBreaksSchema).set({ startedAt: new Date(cutoff.getTime() - 1_800_000) }).where(eq(WorkTimeBreaksSchema.sessionId, running.id))
      await db.insert(WorkTimeBreaksSchema).values([
        { sessionId: running.id, startedAt: new Date(startedAt.getTime() + 3_600_000), endedAt: new Date(startedAt.getTime() + 7_200_000) },
        { sessionId: running.id, startedAt: new Date(cutoff.getTime() + 3_600_000), endedAt: new Date(cutoff.getTime() + 7_200_000) },
      ])

      const stopped = await new WorkTimeRepository().autoStopOverdue()
      expect(stopped).toContainEqual({ id: running.id, organizationId: orgId, userId: member.id })

      const status = await api.get(url(orgId, '/status'), { headers: member.headers })
      expect(status.data.response.state).toBe('off')
      const [row] = await db.select().from(WorkTimeSessionsSchema).where(eq(WorkTimeSessionsSchema.id, running.id))
      expect(row.autoStopped).toBe(true)
      expect(row.endedAt?.getTime()).toBe(cutoff.getTime())
      const pauses = await db.select().from(WorkTimeBreaksSchema).where(eq(WorkTimeBreaksSchema.sessionId, running.id)).orderBy(WorkTimeBreaksSchema.startedAt)
      expect(pauses.map((pause) => pause.endedAt?.getTime())).toEqual([startedAt.getTime() + 7_200_000, cutoff.getTime()])

      const edited = await api.patch(url(orgId, `/sessions/${running.id}`), { note: 'forgot to clock out' }, { headers: member.headers })
      expect(edited.status).toBe(200)
    })
  })
})
