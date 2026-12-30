import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { registerWorkTimeTools } from '../../tools/work-time.js'
import { api, captureServer, call, parse, ts } from './setup.js'

const { server, tools } = captureServer()
registerWorkTimeTools({ server, api })

let organizationId: number

beforeAll(async () => {
  const org = await api.organizations.create({ name: `Work time MCP ${ts()}` })
  organizationId = org.id
})

afterAll(async () => {
  if (organizationId) await api.organizations.delete(organizationId).catch(() => undefined)
})

describe('work time integration', () => {
  it('refuses to clock in until the organization turns working time on', async () => {
    expect(parse(await call(tools, 'get_work_time_settings', { organizationId }))).toEqual({ organizationId, enabled: false })
    const refused = await call(tools, 'clock_in', { organizationId })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain('disabled')

    expect(parse(await call(tools, 'update_work_time_settings', { organizationId, enabled: true }))).toEqual({ organizationId, enabled: true })
  })

  it('clocks in, takes a break and clocks out', async () => {
    expect(parse(await call(tools, 'get_work_time_status', { organizationId })).state).toBe('off')
    expect(parse(await call(tools, 'clock_in', { organizationId })).state).toBe('working')
    expect(parse(await call(tools, 'start_work_break', { organizationId })).state).toBe('on_break')
    expect(parse(await call(tools, 'end_work_break', { organizationId })).state).toBe('working')

    const twice = await call(tools, 'clock_in', { organizationId })
    expect(twice.isError).toBe(true)
    expect(twice.content[0].text).toContain('already_working')

    const off = parse(await call(tools, 'clock_out', { organizationId }))
    expect(off).toEqual({ enabled: true, state: 'off', session: null })
  })

  it('adds, lists, sums up, changes and deletes an entry', async () => {
    const created = parse(await call(tools, 'create_work_time_entry', {
      organizationId,
      startedAt: '2026-11-03T08:00:00Z',
      endedAt: '2026-11-03T16:00:00Z',
      note: 'from MCP',
      breaks: [{ startedAt: '2026-11-03T12:00:00Z', endedAt: '2026-11-03T12:30:00Z' }],
    }))
    expect(created).toMatchObject({ source: 'manual', note: 'from MCP', breakSeconds: 1800, workedSeconds: 8 * 3600 - 1800 })

    const listed = parse(await call(tools, 'list_work_time_entries', { organizationId, from: '2026-11-03T00:00:00Z', to: '2026-11-03' }))
    expect(listed.map((entry: { id: number }) => entry.id)).toEqual([created.id])

    const month = parse(await call(tools, 'get_work_time_month', { organizationId, month: '2026-11', timezone: 'Europe/Berlin' }))
    expect(month.workedSeconds).toBe(8 * 3600 - 1800)
    expect(month.days.find((day: { day: string }) => day.day === '2026-11-03')?.sessionsCount).toBe(1)

    const updated = parse(await call(tools, 'update_work_time_entry', { organizationId, sessionId: created.id, breaks: [], note: null }))
    expect(updated).toMatchObject({ note: null, breakSeconds: 0, workedSeconds: 8 * 3600 })

    const overlap = await call(tools, 'create_work_time_entry', { organizationId, startedAt: '2026-11-03T15:00:00Z', endedAt: '2026-11-03T18:00:00Z' })
    expect(overlap.isError).toBe(true)
    expect(overlap.content[0].text).toContain('overlap')

    expect(parse(await call(tools, 'delete_work_time_entry', { organizationId, sessionId: created.id }))).toEqual({ deleted: true })
  })

  it('refuses every write once the organization turns working time off but keeps entries readable', async () => {
    const kept = parse(await call(tools, 'create_work_time_entry', {
      organizationId,
      startedAt: '2026-11-04T08:00:00Z',
      endedAt: '2026-11-04T12:00:00Z',
    }))
    parse(await call(tools, 'clock_in', { organizationId }))
    parse(await call(tools, 'update_work_time_settings', { organizationId, enabled: false }))
    expect(parse(await call(tools, 'get_work_time_status', { organizationId })).state).toBe('off')

    const refused = [
      await call(tools, 'clock_in', { organizationId }),
      await call(tools, 'start_work_break', { organizationId }),
      await call(tools, 'end_work_break', { organizationId }),
      await call(tools, 'clock_out', { organizationId }),
      await call(tools, 'create_work_time_entry', { organizationId, startedAt: '2026-11-04T13:00:00Z', endedAt: '2026-11-04T14:00:00Z' }),
      await call(tools, 'update_work_time_entry', { organizationId, sessionId: kept.id, note: 'off' }),
      await call(tools, 'delete_work_time_entry', { organizationId, sessionId: kept.id }),
    ]
    for (const result of refused) {
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('disabled')
    }

    expect(parse(await call(tools, 'get_work_time_status', { organizationId })).enabled).toBe(false)
    const listed = parse(await call(tools, 'list_work_time_entries', { organizationId, from: '2026-11-04T00:00:00Z', to: '2026-11-04' }))
    expect(listed.map((entry: { id: number }) => entry.id)).toEqual([kept.id])
    expect(parse(await call(tools, 'get_work_time_month', { organizationId, month: '2026-11' })).workedSeconds).toBe(4 * 3600)

    parse(await call(tools, 'update_work_time_settings', { organizationId, enabled: true }))
    const stillOff = await call(tools, 'clock_out', { organizationId })
    expect(stillOff.isError).toBe(true)
    expect(stillOff.content[0].text).toContain('not_working')
  })
})
