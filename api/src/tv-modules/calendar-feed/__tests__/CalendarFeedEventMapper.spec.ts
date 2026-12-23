import type { CalendarFeedLocale } from 'taskview-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarFeedLabels } from '../CalendarFeedLabels'
import { codePoints, datesOf, mapTask } from './calendar-feed-unit-fixtures'
import type { CalendarFeedSpecTaskRow } from './calendar-feed-unit-fixtures.types'

const LOCALES: CalendarFeedLocale[] = ['en', 'ru', 'de', 'es', 'pt-BR']

const LABELS = {
  en: { project: 'Project', assigneeYou: 'Assigned to you', assigneesYouAndOthers: 'Assigned to you and {n} more', assigneesCount: 'Number of assignees: {n}', open: 'Open in TaskView', untitled: 'Untitled task', subtaskOf: 'Subtask of' },
  ru: { project: 'Проект', assigneeYou: 'Назначено вам', assigneesYouAndOthers: 'Назначено вам и ещё {n}', assigneesCount: 'Число исполнителей: {n}', open: 'Открыть в TaskView', untitled: 'Задача без названия', subtaskOf: 'Подзадача' },
  de: { project: 'Projekt', assigneeYou: 'Ihnen zugewiesen', assigneesYouAndOthers: 'Ihnen und {n} weiteren zugewiesen', assigneesCount: 'Anzahl Zuständige: {n}', open: 'In TaskView öffnen', untitled: 'Aufgabe ohne Titel', subtaskOf: 'Unteraufgabe von' },
  es: { project: 'Proyecto', assigneeYou: 'Asignada a ti', assigneesYouAndOthers: 'Asignada a ti y {n} más', assigneesCount: 'Número de responsables: {n}', open: 'Abrir en TaskView', untitled: 'Tarea sin título', subtaskOf: 'Subtarea de' },
  'pt-BR': { project: 'Projeto', assigneeYou: 'Atribuída a você', assigneesYouAndOthers: 'Atribuída a você e mais {n}', assigneesCount: 'Número de responsáveis: {n}', open: 'Abrir no TaskView', untitled: 'Tarefa sem título', subtaskOf: 'Subtarefa de' },
} as const

function dates(task: Partial<CalendarFeedSpecTaskRow>) {
  return datesOf(mapTask({ task: { startDate: null, endDate: null, startTime: null, endTime: null, ...task } }))
}

function descriptionLines(event: { description: string }): string[] {
  return event.description.split('\n')
}

describe('CalendarFeedEventMapper', () => {
  beforeEach(() => {
    vi.stubEnv('APP_URL', 'https://tasks.example.com')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('date shapes (AC-3, AC-UX-10)', () => {
    it('T-15 an end date alone is an all-day event on that day', () => {
      expect(dates({ endDate: '2026-03-10' })).toEqual({
        start: 'DTSTART;VALUE=DATE:20260310',
        end: 'DTEND;VALUE=DATE:20260311',
        transparent: true,
      })
    })

    it('T-16 a start date alone is an all-day event on that day', () => {
      expect(dates({ startDate: '2026-03-10' })).toEqual({
        start: 'DTSTART;VALUE=DATE:20260310',
        end: 'DTEND;VALUE=DATE:20260311',
        transparent: true,
      })
    })

    it('T-17 a date range without times is all-day and includes the last day', () => {
      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-12' })).toEqual({
        start: 'DTSTART;VALUE=DATE:20260310',
        end: 'DTEND;VALUE=DATE:20260313',
        transparent: true,
      })
    })

    it('T-18 both dates and both times make a timed UTC event', () => {
      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-12', startTime: '09:00:00', endTime: '17:30:00' })).toEqual({
        start: 'DTSTART:20260310T090000Z',
        end: 'DTEND:20260312T173000Z',
        transparent: false,
      })
    })

    it('T-19 a timed event whose end is not after its start lasts one hour', () => {
      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-10', startTime: '10:00:00', endTime: '10:00:00' }).end).toBe('DTEND:20260310T110000Z')
      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-10', startTime: '10:00:00', endTime: '09:00:00' }).end).toBe('DTEND:20260310T110000Z')
      expect(dates({ startDate: '2026-03-12', endDate: '2026-03-10', startTime: '10:00:00', endTime: '17:00:00' })).toEqual({
        start: 'DTSTART:20260312T100000Z',
        end: 'DTEND:20260312T110000Z',
        transparent: false,
      })
    })

    it('T-20 a single date with a time is a one-hour timed event', () => {
      expect(dates({ startDate: '2026-03-10', startTime: '18:00:00' })).toEqual({
        start: 'DTSTART:20260310T180000Z',
        end: 'DTEND:20260310T190000Z',
        transparent: false,
      })
      expect(dates({ endDate: '2026-03-10', endTime: '18:00:00' })).toEqual({
        start: 'DTSTART:20260310T180000Z',
        end: 'DTEND:20260310T190000Z',
        transparent: false,
      })
    })

    it('T-21 a one-hour event at 23:30 on New Year\'s Eve ends in the next year', () => {
      expect(dates({ endDate: '2026-12-31', endTime: '23:30:00' })).toEqual({
        start: 'DTSTART:20261231T233000Z',
        end: 'DTEND:20270101T003000Z',
        transparent: false,
      })
    })

    it('T-22 both dates with only one time are all-day over the stored dates', () => {
      const expected = { start: 'DTSTART;VALUE=DATE:20260310', end: 'DTEND;VALUE=DATE:20260313', transparent: true }

      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-12', startTime: '09:00:00' })).toEqual(expected)
      expect(dates({ startDate: '2026-03-10', endDate: '2026-03-12', endTime: '17:00:00' })).toEqual(expected)
    })

    it('T-23 an end date with only a start time is all-day on the end date', () => {
      expect(dates({ endDate: '2026-03-10', startTime: '09:00:00' })).toEqual({
        start: 'DTSTART;VALUE=DATE:20260310',
        end: 'DTEND;VALUE=DATE:20260311',
        transparent: true,
      })
    })

    it('T-24 a date-only range that ends before it starts is one day long; leap day and year end roll over', () => {
      expect(dates({ startDate: '2026-03-12', endDate: '2026-03-10' })).toEqual({
        start: 'DTSTART;VALUE=DATE:20260312',
        end: 'DTEND;VALUE=DATE:20260313',
        transparent: true,
      })
      expect(dates({ endDate: '2028-02-28' }).end).toBe('DTEND;VALUE=DATE:20280229')
      expect(dates({ endDate: '2028-02-29' }).end).toBe('DTEND;VALUE=DATE:20280301')
      expect(dates({ endDate: '2026-12-31' }).end).toBe('DTEND;VALUE=DATE:20270101')
    })

    it('T-25 drops the seconds of a stored time', () => {
      expect(dates({ startDate: '2026-03-10', startTime: '09:15:45' }).start).toBe('DTSTART:20260310T091500Z')
    })
  })

  describe('SUMMARY (SEC-23)', () => {
    it('T-26 keeps 255 code points, cuts 256 to 255, never splits an emoji, and turns a line break into one space', () => {
      const exact = 'a'.repeat(255)
      expect(mapTask({ task: { description: exact } }).summary).toBe(exact)
      expect(mapTask({ task: { description: 'b'.repeat(256) } }).summary).toBe('b'.repeat(255))

      const emoji = mapTask({ task: { description: '😀'.repeat(300) } }).summary
      expect(codePoints(emoji)).toBe(255)
      expect(emoji).toBe('😀'.repeat(255))
      expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)

      expect(mapTask({ task: { description: 'first\nsecond' } }).summary).toBe('first second')
      expect(mapTask({ task: { description: 'first\r\nsecond' } }).summary).toBe('first second')
    })

    it.each(LOCALES)('T-27 an empty, blank or missing title becomes the untitled label in %s', (locale) => {
      for (const description of [null, '', '   ']) {
        expect(mapTask({ task: { description }, locale }).summary).toBe(LABELS[locale].untitled)
      }
    })

    it('T-28 prefixes a completed task with a check mark that does not count toward the 255', () => {
      expect(mapTask({ task: { description: 'Done', complete: true } }).summary).toBe('✓ Done')
      const long = mapTask({ task: { description: 'c'.repeat(300), complete: true } }).summary
      expect(long).toBe(`✓ ${'c'.repeat(255)}`)
      expect(codePoints(long)).toBe(257)
      expect(mapTask({ task: { description: 'Open', complete: false } }).summary).toBe('Open')
      expect(mapTask({ task: { description: 'Open', complete: null } }).summary).toBe('Open')
    })
  })

  describe('DESCRIPTION (AC-4, SEC-18)', () => {
    it('T-29 starts with the project line; a missing name is empty and a long one is cut to 255', () => {
      expect(descriptionLines(mapTask({ task: { goalName: 'Alpha' } }))[0]).toBe('Project: Alpha')
      expect(descriptionLines(mapTask({ task: { goalName: null } }))[0]).toBe('Project: ')
      expect(descriptionLines(mapTask({ task: { goalName: 'Ж'.repeat(300) } }))[0]).toBe(`Project: ${'Ж'.repeat(255)}`)
    })

    it.each([
      [true, true, 1, 'Assigned to you'],
      [true, true, 3, 'Assigned to you and 2 more'],
      [true, false, 2, 'Number of assignees: 2'],
      [true, false, 0, null],
      [false, true, 3, 'Assigned to you'],
      [false, false, 2, null],
      [false, true, 1, 'Assigned to you'],
    ])('T-30 with canWatchAssignees=%s, mine=%s, total=%s the assignee line is %s', (canWatchAssignees, mine, total, expected) => {
      vi.stubEnv('APP_URL', '')

      const lines = descriptionLines(mapTask({ canWatchAssignees, counts: { total, mine } }))

      expect(lines).toEqual(expected === null ? ['Project: Alpha'] : ['Project: Alpha', expected])
    })

    it('T-30 a task with no assignee at all has no assignee line', () => {
      vi.stubEnv('APP_URL', '')

      expect(descriptionLines(mapTask({ counts: null }))).toEqual(['Project: Alpha'])
    })

    it('T-31 adds the link to the task from APP_URL, and the same link as the event URL', () => {
      const event = mapTask({ counts: { total: 1, mine: true } })

      expect(descriptionLines(event)).toEqual(['Project: Alpha', 'Assigned to you', 'Open in TaskView: https://tasks.example.com/acme/12/-1401/34'])
      expect(event.url).toBe('https://tasks.example.com/acme/12/-1401/34')
    })

    it.each([
      ['APP_URL is unset', { appUrl: '', slug: 'acme' }],
      ['the organization has no slug', { appUrl: 'https://tasks.example.com', slug: null }],
      ['APP_URL is not an http(s) address', { appUrl: 'javascript:alert(1)', slug: 'acme' }],
    ])('T-31 leaves out the link line and the URL when %s', (_case, setup) => {
      vi.stubEnv('APP_URL', setup.appUrl)

      const event = mapTask({ task: { orgSlug: setup.slug } })

      expect(descriptionLines(event)).toEqual(['Project: Alpha'])
      expect(event.url ?? null).toBeNull()
      expect(event.description).not.toContain('javascript:')
    })

    it('T-31 does not double the slash when APP_URL ends with one (§0.5 pin)', () => {
      vi.stubEnv('APP_URL', 'https://tasks.example.com/')

      const event = mapTask()

      expect(event.url).toBe('https://tasks.example.com/acme/12/-1401/34')
      expect(event.description).toContain('Open in TaskView: https://tasks.example.com/acme/12/-1401/34')
    })

    it('T-167 a subtask names its parent right after the project line', () => {
      const event = mapTask({ task: { parentDescription: 'Parent task' }, counts: { total: 1, mine: true } })

      expect(descriptionLines(event)).toEqual([
        'Project: Alpha',
        'Subtask of: Parent task',
        'Assigned to you',
        'Open in TaskView: https://tasks.example.com/acme/12/-1401/34',
      ])
    })

    it('T-167 a top-level task has no parent line', () => {
      expect(mapTask({ task: { parentDescription: null } }).description).not.toContain('Subtask of')
    })

    it('T-167 the parent title is kept on one line, cut to 255 and named when it is empty', () => {
      expect(descriptionLines(mapTask({ task: { parentDescription: 'a\r\nb' } }))[1]).toBe('Subtask of: a b')
      expect(descriptionLines(mapTask({ task: { parentDescription: 'Ж'.repeat(300) } }))[1]).toBe(`Subtask of: ${'Ж'.repeat(255)}`)
      expect(descriptionLines(mapTask({ task: { parentDescription: '  ' } }))[1]).toBe('Subtask of: Untitled task')
    })

    it('T-32 encodes the organization slug in the link (SEC-20)', () => {
      const event = mapTask({ task: { orgSlug: 'a b/ü?#' } })

      expect(event.url).toBe('https://tasks.example.com/a%20b%2F%C3%BC%3F%23/12/-1401/34')
      const parsed = new URL(event.url!)
      expect(parsed.host).toBe('tasks.example.com')
      expect(parsed.pathname).toBe('/a%20b%2F%C3%BC%3F%23/12/-1401/34')
      expect(parsed.search).toBe('')
      expect(parsed.hash).toBe('')
    })
  })

  describe('UID (SEC-21)', () => {
    it('T-33 takes the host of APP_URL, without port or path', () => {
      vi.stubEnv('APP_URL', 'https://tasks.example.com:8443/app')

      expect(mapTask().uid).toBe('task-34@tasks.example.com')
    })

    it.each([['unset', ''], ['unparseable', 'not a url']])('T-33 falls back to "taskview" when APP_URL is %s', (_case, appUrl) => {
      vi.stubEnv('APP_URL', appUrl)

      expect(mapTask().uid).toBe('task-34@taskview')
    })

    it('T-33 the event UID uses the host the renderer passes in, not the env at map time', () => {
      vi.stubEnv('APP_URL', 'https://other.example.org')

      expect(mapTask({ uidHost: 'tasks.example.com' }).uid).toBe('task-34@tasks.example.com')
    })

    it('T-33 carries only the task id and the host', () => {
      expect(mapTask({ task: { id: 987 } }).uid).toMatch(/^task-987@[a-z0-9.-]+$/)
      expect(mapTask().uid).not.toContain('tvc_')
      expect(mapTask().uid).not.toContain('@mail')
    })
  })

  describe('labels (AC-13, AC-21)', () => {
    it.each(LOCALES)('T-34 the %s label set is the one the contract fixes', (locale) => {
      expect(CalendarFeedLabels.for(locale)).toEqual(LABELS[locale])
    })

    it.each(LOCALES)('T-34 %s lines are rendered with the count filled in', (locale) => {
      vi.stubEnv('APP_URL', 'https://tasks.example.com')
      const labels = LABELS[locale]

      const others = mapTask({ locale, counts: { total: 4, mine: true } })
      const count = mapTask({ locale, counts: { total: 2, mine: false } })
      const you = mapTask({ locale, counts: { total: 1, mine: true } })

      expect(descriptionLines(others)).toEqual([
        `${labels.project}: Alpha`,
        labels.assigneesYouAndOthers.replace('{n}', '3'),
        `${labels.open}: https://tasks.example.com/acme/12/-1401/34`,
      ])
      expect(descriptionLines(count)[1]).toBe(labels.assigneesCount.replace('{n}', '2'))
      expect(descriptionLines(you)[1]).toBe(labels.assigneeYou)
      for (const event of [others, count, you]) expect(event.description).not.toContain('{n}')
    })

    it.each(LOCALES)('T-167 %s names the parent of a subtask', (locale) => {
      const event = mapTask({ locale, task: { parentDescription: 'Parent' } })

      expect(descriptionLines(event)[1]).toBe(`${LABELS[locale].subtaskOf}: Parent`)
    })
  })
})
