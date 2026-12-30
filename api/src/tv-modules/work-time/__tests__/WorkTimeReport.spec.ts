import { describe, expect, it } from 'vitest'
import { WorkTimeCalendar } from '../WorkTimeCalendar'
import { WorkTimeCsv } from '../WorkTimeCsv'
import { WorkTimePresenter } from '../WorkTimePresenter'
import type { WorkTimeBreakRow, WorkTimeSessionRow, WorkTimeSessionWithBreaks } from '../types'

const at = (iso: string) => new Date(iso)

let nextId = 1
const session = (over: Partial<WorkTimeSessionRow>): WorkTimeSessionRow => ({
  id: nextId++,
  organizationId: 1,
  userId: 1,
  startedAt: at('2026-12-01T08:00:00Z'),
  endedAt: at('2026-12-01T16:00:00Z'),
  source: 'clock',
  note: null,
  autoStopped: false,
  editedAt: null,
  createdAt: at('2026-12-01T08:00:00Z'),
  ...over,
})
const pause = (sessionId: number, startedAt: string, endedAt: string | null): WorkTimeBreakRow => ({
  id: nextId++,
  sessionId,
  startedAt: at(startedAt),
  endedAt: endedAt ? at(endedAt) : null,
})
const item = (row: WorkTimeSessionRow, breaks: WorkTimeBreakRow[] = []): WorkTimeSessionWithBreaks => ({ session: row, breaks })

describe('WorkTimeCalendar', () => {
  it('turns a month into instants of that time zone', () => {
    const range = WorkTimeCalendar.monthRange({ month: '2026-12', timezone: 'Europe/Berlin' })
    expect(range.from.toISOString()).toBe('2026-11-30T23:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-12-31T23:00:00.000Z')
  })

  it('lists every day of the month', () => {
    const days = WorkTimeCalendar.monthDays({ month: '2028-02', timezone: 'UTC' })
    expect(days).toHaveLength(29)
    expect(days[0]).toBe('2028-02-01')
    expect(days[28]).toBe('2028-02-29')
  })

  it('names the local day and time of an instant', () => {
    const date = at('2026-12-31T23:30:00Z')
    expect(WorkTimeCalendar.day({ date, timezone: 'Europe/Berlin' })).toBe('2027-01-01')
    expect(WorkTimeCalendar.time({ date, timezone: 'Europe/Berlin' })).toBe('00:30')
    expect(WorkTimeCalendar.day({ date, timezone: 'America/New_York' })).toBe('2026-12-31')
  })
})

describe('WorkTimePresenter.session', () => {
  it('subtracts breaks from the worked time', () => {
    const row = session({})
    const presented = WorkTimePresenter.session({
      item: item(row, [pause(row.id, '2026-12-01T12:00:00Z', '2026-12-01T12:30:00Z')]),
      now: at('2026-12-02T00:00:00Z'),
    })
    expect(presented.breakSeconds).toBe(1800)
    expect(presented.workedSeconds).toBe(8 * 3600 - 1800)
    expect(presented.breaks).toHaveLength(1)
  })

  it('counts a running session and a running break up to now', () => {
    const row = session({ endedAt: null })
    const presented = WorkTimePresenter.session({
      item: item(row, [pause(row.id, '2026-12-01T10:00:00Z', null)]),
      now: at('2026-12-01T10:15:00Z'),
    })
    expect(presented.endedAt).toBeNull()
    expect(presented.breakSeconds).toBe(900)
    expect(presented.workedSeconds).toBe(2 * 3600)
  })
})

describe('WorkTimePresenter.month', () => {
  it('adds sessions up per local day of their start', () => {
    const late = session({ startedAt: at('2026-12-01T23:30:00Z'), endedAt: at('2026-12-02T02:30:00Z') })
    const morning = session({ startedAt: at('2026-12-02T08:00:00Z'), endedAt: at('2026-12-02T10:00:00Z') })
    const month = WorkTimePresenter.month({
      month: '2026-12',
      timezone: 'Europe/Berlin',
      items: [item(late), item(morning)],
      now: at('2026-12-29T00:00:00Z'),
    })
    expect(month.days).toHaveLength(31)
    expect(month.days.find((day) => day.day === '2026-12-01')?.workedSeconds).toBe(0)
    const second = month.days.find((day) => day.day === '2026-12-02')
    expect(second?.sessionsCount).toBe(2)
    expect(second?.workedSeconds).toBe(5 * 3600)
    expect(month.workedSeconds).toBe(5 * 3600)
  })
})

describe('WorkTimeCsv', () => {
  it('writes one row per session in local time with a header', () => {
    const row = session({ note: 'standup, review' })
    const file = WorkTimeCsv.build({
      month: '2026-12',
      timezone: 'Europe/Berlin',
      items: [item(row, [pause(row.id, '2026-12-01T12:00:00Z', '2026-12-01T12:30:00Z')])],
      now: at('2026-12-29T00:00:00Z'),
    })
    const lines = file.content.trim().split('\r\n')
    expect(file.name).toBe('work-time-2026-12.csv')
    expect(lines[0]).toBe('Date,Start,End,Break minutes,Worked minutes,Worked hours,Source,Note')
    expect(lines[1]).toBe('2026-12-01,09:00,17:00,30,450,7.50,clock,"standup, review"')
  })

  it('keeps a note that a spreadsheet would run as a formula as plain text', () => {
    const file = WorkTimeCsv.build({
      month: '2026-12',
      timezone: 'UTC',
      items: [item(session({ note: '=HYPERLINK("x")' }))],
      now: at('2026-12-29T00:00:00Z'),
    })
    expect(file.content).toContain(`"'=HYPERLINK(""x"")"`)
  })

  it('leaves the end of a running session empty', () => {
    const file = WorkTimeCsv.build({
      month: '2026-12',
      timezone: 'UTC',
      items: [item(session({ endedAt: null }))],
      now: at('2026-12-01T09:00:00Z'),
    })
    expect(file.content.trim().split('\r\n')[1]).toBe('2026-12-01,08:00,,0,60,1.00,clock,')
  })
})
