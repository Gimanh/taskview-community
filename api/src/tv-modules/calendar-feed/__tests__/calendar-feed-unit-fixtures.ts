import ICAL from 'ical.js'
import { CalendarFeedEventMapper } from '../CalendarFeedEventMapper'
import { CalendarFeedIcsWriter } from '../CalendarFeedIcsWriter'
import { CalendarFeedLabels } from '../CalendarFeedLabels'
import type { CalendarFeedEvent } from '../types'
import type {
  CalendarFeedSpecDates,
  CalendarFeedSpecMapArgs,
  CalendarFeedSpecTaskRow,
  CalendarFeedSpecTextOverride,
  CalendarFeedSpecWriteArgs,
} from './calendar-feed-unit-fixtures.types'

export const SPEC_NOW = new Date('2026-12-21T10:11:12.999Z')

export function taskRow(overrides: Partial<CalendarFeedSpecTaskRow> = {}): CalendarFeedSpecTaskRow {
  return {
    id: 34,
    goalId: 12,
    description: 'Base task',
    startDate: null,
    endDate: '2026-03-10',
    startTime: null,
    endTime: null,
    complete: false,
    goalName: 'Alpha',
    orgSlug: 'acme',
    parentDescription: null,
    ...overrides,
  }
}

export function mapTask(args: CalendarFeedSpecMapArgs = {}): CalendarFeedEvent {
  const event = CalendarFeedEventMapper.map({
    task: taskRow(args.task),
    assignees: args.counts ?? { total: 0, mine: false },
    canWatchAssignees: args.canWatchAssignees ?? true,
    labels: CalendarFeedLabels.for(args.locale ?? 'en'),
    uidHost: args.uidHost ?? CalendarFeedEventMapper.uidHost(),
  })
  if (!event) throw new Error(`the mapper gave no event for ${JSON.stringify(args.task)}`)
  return event
}

export function withText(event: CalendarFeedEvent, text: CalendarFeedSpecTextOverride): CalendarFeedEvent {
  return {
    ...event,
    ...(text.summary !== undefined ? { summary: text.summary } : {}),
    ...(text.description !== undefined ? { description: text.description } : {}),
  }
}

export function writeEvents(args: CalendarFeedSpecWriteArgs): string {
  return CalendarFeedIcsWriter.write({ events: args.events, now: args.now ?? SPEC_NOW })
}

export function physicalLines(body: string): string[] {
  const lines = body.split('\r\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function unfold(body: string): string[] {
  const logical: string[] = []
  for (const line of physicalLines(body)) {
    if (line.startsWith(' ') && logical.length > 0) logical[logical.length - 1] += line.slice(1)
    else logical.push(line)
  }
  return logical
}

export function propertyName(line: string): string {
  const match = /^[^;:]+/.exec(line)
  return match ? match[0] : ''
}

export function veventBlocks(body: string): string[][] {
  const blocks: string[][] = []
  let current: string[] | null = null
  for (const line of unfold(body)) {
    if (line === 'BEGIN:VEVENT') current = []
    else if (line === 'END:VEVENT' && current) {
      blocks.push(current)
      current = null
    } else if (current) current.push(line)
  }
  return blocks
}

export function lineOf(block: string[], name: string): string | undefined {
  return block.find((line) => propertyName(line) === name)
}

export function rawValueOf(block: string[], name: string): string | undefined {
  const line = lineOf(block, name)
  return line === undefined ? undefined : line.slice(line.indexOf(':') + 1)
}

export function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_all, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch))
}

export function parseCalendar(body: string): ICAL.Component {
  return new ICAL.Component(ICAL.parse(body))
}

export function parsedEvents(body: string): ICAL.Component[] {
  return parseCalendar(body).getAllSubcomponents('vevent')
}

export function datesOf(event: CalendarFeedEvent): CalendarFeedSpecDates {
  const [block] = veventBlocks(writeEvents({ events: [event] }))
  return {
    start: lineOf(block, 'DTSTART') ?? '',
    end: lineOf(block, 'DTEND') ?? '',
    transparent: lineOf(block, 'TRANSP') === 'TRANSP:TRANSPARENT',
  }
}

export function codePoints(value: string): number {
  return Array.from(value).length
}

export function octets(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
