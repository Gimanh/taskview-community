import { describe, it, expect } from 'vitest'
import { registerWorkTimeTools } from '../tools/work-time.js'
import { mockServer, mockApi, apiReturn, apiThrow, findTool } from './setup.js'

const capture = () => {
  const calls: Record<string, unknown>[] = []
  const method = (args: Record<string, unknown>) => {
    calls.push(args)
    return Promise.resolve({ ok: true })
  }
  return { calls, method }
}

describe('work-time tools', () => {
  it('registers all work-time tools', () => {
    const { server, tools } = mockServer()
    registerWorkTimeTools({ server, api: mockApi() })

    expect(tools.map((t) => t.name)).toEqual([
      'get_work_time_settings',
      'update_work_time_settings',
      'get_work_time_status',
      'clock_in',
      'start_work_break',
      'end_work_break',
      'clock_out',
      'list_work_time_entries',
      'create_work_time_entry',
      'update_work_time_entry',
      'delete_work_time_entry',
      'get_work_time_month',
    ])
  })

  it('clocks in with the organization and returns the status', async () => {
    const { server, tools } = mockServer()
    const clockIn = capture()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { clockIn: clockIn.method } }) })

    const res = await findTool(tools, 'clock_in').cb({ organizationId: 7 })
    expect(clockIn.calls).toEqual([{ organizationId: 7 }])
    expect(res.content[0].text).toContain('"ok": true')
  })

  it('covers a date-only end of the entry list as the whole day', async () => {
    const { server, tools } = mockServer()
    const fetchSessions = capture()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { fetchSessions: fetchSessions.method } }) })

    await findTool(tools, 'list_work_time_entries').cb({ organizationId: 3, from: '2026-12-01T00:00:00Z', to: '2026-12-31' })
    expect(fetchSessions.calls).toEqual([{ organizationId: 3, from: '2026-12-01T00:00:00Z', to: '2026-12-31T23:59:59.999Z' }])
  })

  it('passes an entry with its breaks and note', async () => {
    const { server, tools } = mockServer()
    const createSession = capture()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { createSession: createSession.method } }) })

    const breaks = [{ startedAt: '2026-12-29T12:00:00Z', endedAt: '2026-12-29T12:30:00Z' }]
    await findTool(tools, 'create_work_time_entry').cb({
      organizationId: 3, startedAt: '2026-12-29T08:00:00Z', endedAt: '2026-12-29T16:00:00Z', note: 'workshop', breaks,
    })
    expect(createSession.calls).toEqual([{
      organizationId: 3, startedAt: '2026-12-29T08:00:00Z', endedAt: '2026-12-29T16:00:00Z', note: 'workshop', breaks,
    }])
  })

  it('sends only the fields an update changes', async () => {
    const { server, tools } = mockServer()
    const updateSession = capture()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { updateSession: updateSession.method } }) })

    await findTool(tools, 'update_work_time_entry').cb({ organizationId: 3, sessionId: 11, note: null })
    expect(updateSession.calls).toEqual([{
      organizationId: 3, sessionId: 11, startedAt: undefined, endedAt: undefined, note: null, breaks: undefined,
    }])
  })

  it('counts the month in UTC unless a timezone is given', async () => {
    const { server, tools } = mockServer()
    const fetchMonth = capture()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { fetchMonth: fetchMonth.method } }) })

    await findTool(tools, 'get_work_time_month').cb({ organizationId: 3, month: '2026-12' })
    await findTool(tools, 'get_work_time_month').cb({ organizationId: 3, month: '2026-12', timezone: 'Europe/Berlin' })
    expect(fetchMonth.calls).toEqual([
      { organizationId: 3, month: '2026-12', timezone: 'UTC' },
      { organizationId: 3, month: '2026-12', timezone: 'Europe/Berlin' },
    ])
  })

  it('reports an API error as a tool error', async () => {
    const { server, tools } = mockServer()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { clockOut: apiThrow('not working') } }) })

    const res = await findTool(tools, 'clock_out').cb({ organizationId: 1 })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('not working')
  })

  it('returns the status the API gave', async () => {
    const { server, tools } = mockServer()
    registerWorkTimeTools({ server, api: mockApi({ workTime: { fetchStatus: apiReturn({ enabled: true, state: 'on_break', session: null }) } }) })

    const res = await findTool(tools, 'get_work_time_status').cb({ organizationId: 1 })
    expect(res.content[0].text).toContain('"state": "on_break"')
  })
})
