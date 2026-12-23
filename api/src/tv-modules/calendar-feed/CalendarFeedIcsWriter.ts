import {
  CALENDAR_FEED_CALENDAR_NAME,
  CALENDAR_FEED_LINE_MAX_OCTETS,
  CALENDAR_FEED_PRODID,
  CALENDAR_FEED_REFRESH_INTERVAL,
  type CalendarFeedEventLinesArgs,
  type CalendarFeedWriteArgs,
} from './types'

export class CalendarFeedIcsWriter {
  private static readonly LINE_BREAK = '\r\n'
  private static readonly CONTINUATION = ' '

  static write(args: CalendarFeedWriteArgs): string {
    const stamp = CalendarFeedIcsWriter.stampOf(args.now)
    const name = CalendarFeedIcsWriter.text(CALENDAR_FEED_CALENDAR_NAME)
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      `PRODID:${CALENDAR_FEED_PRODID}`,
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `NAME:${name}`,
      `X-WR-CALNAME:${name}`,
      `REFRESH-INTERVAL;VALUE=DURATION:${CALENDAR_FEED_REFRESH_INTERVAL}`,
      `X-PUBLISHED-TTL:${CALENDAR_FEED_REFRESH_INTERVAL}`,
    ]
    for (const event of args.events) {
      lines.push(...CalendarFeedIcsWriter.eventLines({ event, stamp }))
    }
    lines.push('END:VCALENDAR')
    return lines.map((line) => CalendarFeedIcsWriter.fold(line)).join(CalendarFeedIcsWriter.LINE_BREAK) + CalendarFeedIcsWriter.LINE_BREAK
  }

  static text(value: string): string {
    const normalized = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    let out = ''
    for (const char of normalized) {
      const code = char.codePointAt(0) ?? 0
      if (code === 0x0a) {
        out += '\\n'
        continue
      }
      if (CalendarFeedIcsWriter.isStrippedControl(code)) continue
      if (char === '\\' || char === ';' || char === ',') {
        out += `\\${char}`
        continue
      }
      out += char
    }
    return out
  }

  static fold(line: string): string {
    const parts: string[] = []
    let current = ''
    let size = 0
    let limit = CALENDAR_FEED_LINE_MAX_OCTETS
    for (const char of line) {
      const octets = Buffer.byteLength(char, 'utf8')
      if (size + octets > limit) {
        parts.push(current)
        current = ''
        size = 0
        limit = CALENDAR_FEED_LINE_MAX_OCTETS - CalendarFeedIcsWriter.CONTINUATION.length
      }
      current += char
      size += octets
    }
    parts.push(current)
    return parts.join(CalendarFeedIcsWriter.LINE_BREAK + CalendarFeedIcsWriter.CONTINUATION)
  }

  private static eventLines(args: CalendarFeedEventLinesArgs): string[] {
    const { event, stamp } = args
    const allDay = event.timing.kind === 'allDay'
    const dateParam = allDay ? ';VALUE=DATE' : ''
    const lines = [
      'BEGIN:VEVENT',
      `UID:${CalendarFeedIcsWriter.text(event.uid)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART${dateParam}:${event.timing.start}`,
      `DTEND${dateParam}:${event.timing.end}`,
      `SUMMARY:${CalendarFeedIcsWriter.text(event.summary)}`,
      `DESCRIPTION:${CalendarFeedIcsWriter.text(event.description)}`,
    ]
    const url = event.url ? CalendarFeedIcsWriter.uri(event.url) : ''
    if (url) lines.push(`URL:${url}`)
    if (allDay) lines.push('TRANSP:TRANSPARENT')
    lines.push('END:VEVENT')
    return lines
  }

  private static uri(value: string): string {
    return Array.from(value)
      .filter((char) => {
        const code = char.codePointAt(0) ?? 0
        return code > 0x20 && code !== 0x7f
      })
      .join('')
  }

  private static stampOf(now: Date): string {
    return `${now.toISOString().slice(0, 19).replaceAll('-', '').replaceAll(':', '')}Z`
  }

  private static isStrippedControl(code: number): boolean {
    return code <= 0x08 || (code >= 0x0b && code <= 0x1f) || code === 0x7f
  }
}
