import { describe, expect, it } from 'vitest'
import { WorkTimeRules } from '../WorkTimeRules'

const at = (iso: string) => new Date(iso)
const now = at('2026-12-29T18:00:00Z')

describe('WorkTimeRules.sessionRangeError', () => {
  it('accepts a closed session in the past', () => {
    expect(WorkTimeRules.sessionRangeError({ startedAt: at('2026-12-29T08:00:00Z'), endedAt: at('2026-12-29T17:00:00Z'), now })).toBeNull()
  })

  it('refuses an end that is not after the start', () => {
    expect(WorkTimeRules.sessionRangeError({ startedAt: at('2026-12-29T08:00:00Z'), endedAt: at('2026-12-29T08:00:00Z'), now })).toMatch(/later/)
  })

  it('refuses an end in the future beyond a minute of clock skew', () => {
    expect(WorkTimeRules.sessionRangeError({ startedAt: at('2026-12-29T17:00:00Z'), endedAt: at('2026-12-29T18:00:30Z'), now })).toBeNull()
    expect(WorkTimeRules.sessionRangeError({ startedAt: at('2026-12-29T17:00:00Z'), endedAt: at('2026-12-29T18:05:00Z'), now })).toMatch(/future/)
  })

  it('refuses a session longer than 24 hours', () => {
    expect(WorkTimeRules.sessionRangeError({ startedAt: at('2026-12-27T08:00:00Z'), endedAt: at('2026-12-28T08:00:01Z'), now })).toMatch(/24 hours/)
  })
})

describe('WorkTimeRules.breaksError', () => {
  const session = { startedAt: at('2026-12-29T08:00:00Z'), endedAt: at('2026-12-29T17:00:00Z') }

  it('accepts breaks inside the session in any order', () => {
    const breaks = [
      { startedAt: at('2026-12-29T15:00:00Z'), endedAt: at('2026-12-29T15:15:00Z') },
      { startedAt: at('2026-12-29T12:00:00Z'), endedAt: at('2026-12-29T12:30:00Z') },
    ]
    expect(WorkTimeRules.breaksError({ ...session, breaks })).toBeNull()
  })

  it('refuses a break outside the session', () => {
    const breaks = [{ startedAt: at('2026-12-29T07:30:00Z'), endedAt: at('2026-12-29T08:30:00Z') }]
    expect(WorkTimeRules.breaksError({ ...session, breaks })).toMatch(/inside/)
  })

  it('refuses overlapping breaks', () => {
    const breaks = [
      { startedAt: at('2026-12-29T12:00:00Z'), endedAt: at('2026-12-29T12:30:00Z') },
      { startedAt: at('2026-12-29T12:20:00Z'), endedAt: at('2026-12-29T12:40:00Z') },
    ]
    expect(WorkTimeRules.breaksError({ ...session, breaks })).toMatch(/overlap/)
  })

  it('refuses a break that ends before it starts', () => {
    const breaks = [{ startedAt: at('2026-12-29T12:30:00Z'), endedAt: at('2026-12-29T12:00:00Z') }]
    expect(WorkTimeRules.breaksError({ ...session, breaks })).toMatch(/end after/)
  })
})

describe('WorkTimeRules.rangeError', () => {
  it('accepts up to 62 days and refuses an empty or wider range', () => {
    expect(WorkTimeRules.rangeError({ from: at('2026-11-01T00:00:00Z'), to: at('2026-12-31T00:00:00Z') })).toBeNull()
    expect(WorkTimeRules.rangeError({ from: at('2026-12-01T00:00:00Z'), to: at('2026-12-01T00:00:00Z') })).toMatch(/later/)
    expect(WorkTimeRules.rangeError({ from: at('2026-10-01T00:00:00Z'), to: at('2026-12-31T00:00:00Z') })).toMatch(/62 days/)
  })
})

describe('WorkTimeRules.startError', () => {
  it('refuses a start in the future', () => {
    expect(WorkTimeRules.startError({ startedAt: at('2026-12-29T17:00:00Z'), now })).toBeNull()
    expect(WorkTimeRules.startError({ startedAt: at('2026-12-29T19:00:00Z'), now })).toMatch(/future/)
  })
})
