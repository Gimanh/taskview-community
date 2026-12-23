import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  lineOf,
  mapTask,
  octets,
  parseCalendar,
  parsedEvents,
  physicalLines,
  propertyName,
  rawValueOf,
  seededRandom,
  unescapeText,
  unfold,
  veventBlocks,
  withText,
  writeEvents,
} from './calendar-feed-unit-fixtures'

const FORBIDDEN_COMPONENTS = ['VALARM', 'VTIMEZONE']
const FORBIDDEN_PROPERTIES = ['ATTACH', 'ATTENDEE', 'ORGANIZER', 'X-ALT-DESC', 'RRULE', 'RDATE', 'EXDATE']
const ALLOWED_VEVENT_PROPERTIES = ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'URL', 'TRANSP']

function singleSummary(summary: string): string {
  return writeEvents({ events: [withText(mapTask(), { summary })] })
}

function expectLinesWithinLimit(body: string) {
  for (const line of physicalLines(body)) {
    expect(octets(line), `line too long: ${JSON.stringify(line.slice(0, 40))}`).toBeLessThanOrEqual(75)
  }
}

describe('CalendarFeedIcsWriter', () => {
  beforeEach(() => {
    vi.stubEnv('APP_URL', 'https://tasks.example.com')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('escaping (SEC-19)', () => {
    it('T-1 a title that tries to close the event and open another stays one SUMMARY of one VEVENT', () => {
      const input = 'x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:pwn'
      const body = singleSummary(input)

      const events = parsedEvents(body)
      expect(events).toHaveLength(1)
      expect(events[0].getFirstPropertyValue('summary')).toBe('x\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:pwn')
      expect(physicalLines(body).filter((line) => line.startsWith('END:VEVENT'))).toHaveLength(1)
      expect(physicalLines(body).filter((line) => line.startsWith('BEGIN:VEVENT'))).toHaveLength(1)
    })

    it('T-2 a description that tries to add an ATTACH property adds none', () => {
      const body = writeEvents({ events: [withText(mapTask(), { description: 'a\nATTACH:http://evil' })] })

      const events = parsedEvents(body)
      expect(events).toHaveLength(1)
      expect(events[0].getFirstProperty('attach')).toBeNull()
      expect(events[0].getFirstPropertyValue('description')).toBe('a\nATTACH:http://evil')
      expect(unfold(body).some((line) => line.startsWith('ATTACH'))).toBe(false)
    })

    it('T-3 escapes the backslash first, then semicolon and comma, and parses back to the original', () => {
      const input = ';,\\'
      const body = singleSummary(input)

      const [block] = veventBlocks(body)
      expect(rawValueOf(block, 'SUMMARY')).toBe('\\;\\,\\\\')
      expect(parsedEvents(body)[0].getFirstPropertyValue('summary')).toBe(input)
    })

    it('T-4 CRLF, a lone CR and a lone LF inside a value each become the two characters \\n', () => {
      const body = singleSummary('a\r\nb\rc\nd')

      const [block] = veventBlocks(body)
      expect(rawValueOf(block, 'SUMMARY')).toBe('a\\nb\\nc\\nd')
      for (const line of body.split('\r\n')) {
        expect(line).not.toMatch(/[\r\n]/)
      }
      expect(parsedEvents(body)[0].getFirstPropertyValue('summary')).toBe('a\nb\nc\nd')
    })

    it('T-5 strips C0 controls and DEL, keeps TAB, and leaves C1 controls parseable', () => {
      const c0 = Array.from({ length: 0x20 }, (_, code) => code)
        .filter((code) => code !== 0x09 && code !== 0x0a && code !== 0x0d)
        .map((code) => String.fromCharCode(code))
      const input = `a${c0.join('')}b\u007fc\td\u001be`
      const body = singleSummary(input)

      const [block] = veventBlocks(body)
      expect(rawValueOf(block, 'SUMMARY')).toBe('abc\tde')
      const forbidden = Array.from(body).filter((char) => {
        const code = char.codePointAt(0) ?? 0
        return code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f
      })
      expect(forbidden).toEqual([])
      expect(parsedEvents(body)[0].getFirstPropertyValue('summary')).toBe('abc\tde')

      const c1 = Array.from({ length: 0x20 }, (_, index) => String.fromCharCode(0x80 + index)).join('')
      const c1Body = singleSummary(`x${c1}y`)
      expect(() => parseCalendar(c1Body)).not.toThrow()
      expect(parsedEvents(c1Body)).toHaveLength(1)
    })
  })

  describe('folding (SEC-19)', () => {
    it('T-6 keeps a 75-octet line whole and folds a 76-octet one into 75 octets plus a space and 1 octet', () => {
      const exact = physicalLines(singleSummary('a'.repeat(75 - 'SUMMARY:'.length)))
      const exactLine = exact.find((line) => line.startsWith('SUMMARY:'))!
      expect(octets(exactLine)).toBe(75)
      expect(exact[exact.indexOf(exactLine) + 1].startsWith(' ')).toBe(false)

      const over = physicalLines(singleSummary('a'.repeat(76 - 'SUMMARY:'.length)))
      const index = over.findIndex((line) => line.startsWith('SUMMARY:'))
      expect(octets(over[index])).toBe(75)
      expect(over[index + 1]).toBe(' a')
    })

    it('T-7 folds 5,000 mixed multi-byte characters on code point boundaries and unfolds to the input', () => {
      const parts = ['Ж', 'щ', '漢', '字', '😀', '🧪', 'a']
      const random = seededRandom(7)
      const input = Array.from({ length: 5000 }, () => parts[Math.floor(random() * parts.length)]).join('')
      const body = singleSummary(input)

      for (const line of physicalLines(body)) {
        expect(octets(line)).toBeLessThanOrEqual(75)
        expect(Buffer.from(line, 'utf8').toString('utf8')).not.toContain('�')
        expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
      }
      const [block] = veventBlocks(body)
      expect(unescapeText(rawValueOf(block, 'SUMMARY')!)).toBe(input)
      expect(parsedEvents(body)[0].getFirstPropertyValue('summary')).toBe(input)
    })

    it('T-8 200 seeded-random strings round-trip through write and unfold, every line within 75 octets', () => {
      const alphabet = ['a', 'Z', '7', ' ', ';', ',', '\\', ':', '\n', '\t', 'Ж', 'ё', '漢', '😀', '👍🏽', 'é', '"']
      const random = seededRandom(20261221)
      for (let run = 0; run < 200; run++) {
        const length = 1 + Math.floor(random() * 400)
        const input = Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join('')
        const body = writeEvents({ events: [withText(mapTask(), { summary: input, description: input })] })

        expectLinesWithinLimit(body)
        const [block] = veventBlocks(body)
        expect(unescapeText(rawValueOf(block, 'SUMMARY')!), `run ${run}`).toBe(input)
        expect(unescapeText(rawValueOf(block, 'DESCRIPTION')!), `run ${run}`).toBe(input)
      }
    })

    it('T-9 ends every line with CRLF and the body with END:VCALENDAR CRLF', () => {
      const body = writeEvents({ events: [mapTask(), mapTask({ task: { id: 35, startTime: '09:00:00', endTime: '10:00:00', startDate: '2026-03-10' } })] })

      for (const element of body.split('\r\n')) {
        expect(element).not.toMatch(/[\r\n]/)
      }
      expect(body.endsWith('END:VCALENDAR\r\n')).toBe(true)
      expect(body.endsWith('\r\n\r\n')).toBe(false)
    })
  })

  describe('structure (contract §2.6, SEC-21)', () => {
    it('T-10 writes the calendar header in the contract order and no events for an empty list', () => {
      const body = writeEvents({ events: [] })

      expect(physicalLines(body)).toEqual([
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//TaskView//Calendar Feed//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'NAME:TaskView',
        'X-WR-CALNAME:TaskView',
        'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
        'X-PUBLISHED-TTL:PT1H',
        'END:VCALENDAR',
      ])
      expect(parsedEvents(body)).toHaveLength(0)
    })

    it('T-11 never writes alarms, time zones, attachments, attendees or an organizer, whatever the events hold', () => {
      const events = [
        mapTask({ task: { id: 1 }, counts: { total: 3, mine: true } }),
        mapTask({ task: { id: 2, startDate: '2026-03-10', endDate: '2026-03-12', startTime: '09:00:00', endTime: '17:30:00', complete: true }, counts: { total: 2, mine: false } }),
        mapTask({ task: { id: 3, startDate: '2026-03-10', endDate: '2026-03-12' }, counts: { total: 1, mine: true } }),
      ]
      const body = writeEvents({ events })
      const calendar = parseCalendar(body)

      for (const name of FORBIDDEN_COMPONENTS) {
        expect(calendar.getAllSubcomponents(name.toLowerCase())).toHaveLength(0)
        expect(unfold(body).some((line) => line === `BEGIN:${name}`)).toBe(false)
      }
      expect(calendar.getFirstPropertyValue('method')).toBe('PUBLISH')
      for (const event of calendar.getAllSubcomponents('vevent')) {
        for (const name of FORBIDDEN_PROPERTIES) expect(event.getFirstProperty(name.toLowerCase())).toBeNull()
      }
      for (const block of veventBlocks(body)) {
        for (const line of block) expect(ALLOWED_VEVENT_PROPERTIES).toContain(propertyName(line))
      }
    })

    it('T-12 writes VEVENT properties in the contract order, TRANSP only on all-day events and no URL without a link', () => {
      const allDay = mapTask({ task: { id: 1 } })
      const timed = mapTask({ task: { id: 2, startDate: '2026-03-10', endDate: '2026-03-10', startTime: '09:00:00', endTime: '10:00:00' } })
      vi.stubEnv('APP_URL', '')
      const noLink = mapTask({ task: { id: 3 } })

      const [allDayBlock, timedBlock, noLinkBlock] = veventBlocks(writeEvents({ events: [allDay, timed, noLink] }))

      expect(allDayBlock.map(propertyName)).toEqual(['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'URL', 'TRANSP'])
      expect(lineOf(allDayBlock, 'TRANSP')).toBe('TRANSP:TRANSPARENT')
      expect(timedBlock.map(propertyName)).toEqual(['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'URL'])
      expect(noLinkBlock.map(propertyName)).toEqual(['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'TRANSP'])
    })

    it('T-13 stamps every event with the one response time, in UTC, to the second', () => {
      const body = writeEvents({
        events: [mapTask({ task: { id: 1 } }), mapTask({ task: { id: 2 } }), mapTask({ task: { id: 3 } })],
        now: new Date('2026-12-21T10:11:12.999Z'),
      })

      const stamps = veventBlocks(body).map((block) => lineOf(block, 'DTSTAMP'))
      expect(stamps).toEqual(Array(3).fill('DTSTAMP:20261221T101112Z'))
    })

    it('T-14 three events with hostile titles stay three events with three UIDs (AC-19)', () => {
      const titles = ['x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:pwn', ';,\\', 'a\u0000\u001b\nATTACH:http://evil']
      const events = titles.map((summary, index) => withText(mapTask({ task: { id: index + 1 } }), { summary }))
      const body = writeEvents({ events })

      const parsed = parsedEvents(body)
      expect(parsed).toHaveLength(3)
      expect(new Set(parsed.map((event) => event.getFirstPropertyValue('uid'))).size).toBe(3)
      expect(parsed.map((event) => event.getFirstPropertyValue('summary'))).toEqual([
        'x\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:pwn',
        ';,\\',
        'a\nATTACH:http://evil',
      ])
      expectLinesWithinLimit(body)
    })
  })
})
