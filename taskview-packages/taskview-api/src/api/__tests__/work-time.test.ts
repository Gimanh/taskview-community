import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TvApi } from '@/tv'
import { initApi } from './init-api'

/**
 * Working time records through the API client: settings, clock in and out, manual entries,
 * the month summary and the CSV export, and that a second member never sees the first one's records.
 */
let owner: TvApi
let colleague: TvApi
let organizationId: number

const errorCode = async (promise: Promise<unknown>) => {
  try {
    await promise
    return null
  } catch (err) {
    const response = (err as { response?: { status: number; data?: { code?: string } } }).response
    return { status: response?.status, code: response?.data?.code }
  }
}

beforeAll(async () => {
  const init = await initApi()
  owner = init.$tvApi
  colleague = init.$tvApiForSecondUser
  const org = await owner.organizations.create({ name: `Work time org ${Date.now()}` })
  organizationId = org.id
  await owner.organizations.addMember({ organizationId, email: init.user2Email, role: 'member' })
})

afterAll(async () => {
  if (organizationId) await owner.organizations.delete(organizationId).catch(() => undefined)
})

describe('work time', () => {
  it('starts turned off and is turned on by the owner only', async () => {
    expect(await owner.workTime.fetchSettings({ organizationId })).toEqual({ organizationId, enabled: false })
    expect(await errorCode(colleague.workTime.updateSettings({ organizationId, enabled: true }))).toMatchObject({ status: 403 })
    expect(await errorCode(colleague.workTime.clockIn({ organizationId }))).toEqual({ status: 403, code: 'disabled' })

    expect(await owner.workTime.updateSettings({ organizationId, enabled: true })).toEqual({ organizationId, enabled: true })
    expect((await colleague.workTime.fetchStatus({ organizationId })).enabled).toBe(true)
  })

  it('clocks in, takes a break and clocks out', async () => {
    expect((await colleague.workTime.clockIn({ organizationId })).state).toBe('working')
    expect((await colleague.workTime.startBreak({ organizationId })).state).toBe('on_break')
    expect((await colleague.workTime.endBreak({ organizationId })).state).toBe('working')
    expect(await errorCode(colleague.workTime.clockIn({ organizationId }))).toEqual({ status: 409, code: 'already_working' })
    const off = await colleague.workTime.clockOut({ organizationId })
    expect(off).toEqual({ enabled: true, state: 'off', session: null })
  })

  it('creates, updates and deletes a manual entry', async () => {
    const created = await colleague.workTime.createSession({
      organizationId,
      startedAt: '2026-10-05T08:00:00Z',
      endedAt: '2026-10-05T16:00:00Z',
      note: 'workshop',
      breaks: [{ startedAt: '2026-10-05T12:00:00Z', endedAt: '2026-10-05T12:45:00Z' }],
    })
    expect(created).toMatchObject({ source: 'manual', note: 'workshop', breakSeconds: 2700, workedSeconds: 8 * 3600 - 2700 })

    const updated = await colleague.workTime.updateSession({ organizationId, sessionId: created.id, endedAt: '2026-10-05T17:00:00Z', breaks: [] })
    expect(updated).toMatchObject({ breakSeconds: 0, workedSeconds: 9 * 3600 })

    expect(
      await errorCode(colleague.workTime.createSession({ organizationId, startedAt: '2026-10-05T16:30:00Z', endedAt: '2026-10-05T18:00:00Z' })),
    ).toEqual({ status: 409, code: 'overlap' })

    const day = await colleague.workTime.fetchSessions({ organizationId, from: '2026-10-05T00:00:00Z', to: '2026-10-06T00:00:00Z' })
    expect(day.map((session) => session.id)).toEqual([created.id])

    const month = await colleague.workTime.fetchMonth({ organizationId, month: '2026-10', timezone: 'UTC' })
    expect(month.workedSeconds).toBe(9 * 3600)
    expect(month.days.find((entry) => entry.day === '2026-10-05')?.sessionsCount).toBe(1)

    const csv = await colleague.workTime.exportCsv({ organizationId, month: '2026-10', timezone: 'UTC' })
    const text = typeof csv === 'string' ? csv : await new Response(csv as Blob).text()
    expect(text).toContain('2026-10-05,08:00,17:00,0,540,9.00,manual,workshop')

    expect(await colleague.workTime.deleteSession({ organizationId, sessionId: created.id })).toEqual({ deleted: true })
  })

  it('keeps one member\'s records away from another member', async () => {
    const created = await colleague.workTime.createSession({ organizationId, startedAt: '2026-10-06T08:00:00Z', endedAt: '2026-10-06T09:00:00Z' })
    const ownerView = await owner.workTime.fetchSessions({ organizationId, from: '2026-10-06T00:00:00Z', to: '2026-10-07T00:00:00Z' })
    expect(ownerView).toEqual([])
    expect(await errorCode(owner.workTime.deleteSession({ organizationId, sessionId: created.id }))).toMatchObject({ status: 404 })
    await colleague.workTime.deleteSession({ organizationId, sessionId: created.id })
  })
})
