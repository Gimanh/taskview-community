import { DateTime } from 'luxon'
import { buildTaskDeepLink, isSafeUrl } from '../messaging/utils'
import {
  CALENDAR_FEED_COMPLETED_PREFIX,
  CALENDAR_FEED_TEXT_MAX_CHARS,
  CALENDAR_FEED_TIMED_DEFAULT_MINUTES,
  CALENDAR_FEED_UID_FALLBACK_HOST,
  type CalendarFeedAssigneeLineArgs,
  type CalendarFeedDayRangeArgs,
  type CalendarFeedDescriptionArgs,
  type CalendarFeedEvent,
  type CalendarFeedEventTiming,
  type CalendarFeedLabelSet,
  type CalendarFeedMapArgs,
  type CalendarFeedMomentArgs,
  type CalendarFeedTaskRow,
} from './types'

export class CalendarFeedEventMapper {
  private static readonly DATE_FORMAT = 'yyyyMMdd'
  private static readonly MOMENT_FORMAT = "yyyyMMdd'T'HHmmss'Z'"

  static map(args: CalendarFeedMapArgs): CalendarFeedEvent | null {
    const { task } = args
    const timing = CalendarFeedEventMapper.timingOf(task)
    if (!timing) return null
    const link = buildTaskDeepLink(task.orgSlug, task.goalId, task.id, null)
    const url = link && isSafeUrl(link) ? link : null
    return {
      uid: `task-${task.id}@${args.uidHost}`,
      summary: CalendarFeedEventMapper.summaryOf(args),
      description: CalendarFeedEventMapper.descriptionOf({ ...args, url }),
      url,
      timing,
    }
  }

  static uidHost(): string {
    const raw = process.env.APP_URL?.trim()
    if (!raw || !URL.canParse(raw)) return CALENDAR_FEED_UID_FALLBACK_HOST
    return new URL(raw).hostname || CALENDAR_FEED_UID_FALLBACK_HOST
  }

  static truncate(text: string): string {
    const chars = Array.from(text)
    return chars.length > CALENDAR_FEED_TEXT_MAX_CHARS ? chars.slice(0, CALENDAR_FEED_TEXT_MAX_CHARS).join('') : text
  }

  private static summaryOf(args: CalendarFeedMapArgs): string {
    const { task, labels } = args
    const text = CalendarFeedEventMapper.titleOf(task.description, labels)
    return task.complete === true ? CALENDAR_FEED_COMPLETED_PREFIX + text : text
  }

  private static titleOf(description: string | null, labels: CalendarFeedLabelSet): string {
    const title = (description ?? '').replace(/\r\n|\r|\n/g, ' ')
    return title.trim() === '' ? labels.untitled : CalendarFeedEventMapper.truncate(title)
  }

  private static descriptionOf(args: CalendarFeedDescriptionArgs): string {
    const { task, labels, url } = args
    const lines = [`${labels.project}: ${CalendarFeedEventMapper.truncate(task.goalName ?? '')}`]
    const parent = task.parentDescription
    if (parent !== null) lines.push(`${labels.subtaskOf}: ${CalendarFeedEventMapper.titleOf(parent, labels)}`)
    const assigneeLine = CalendarFeedEventMapper.assigneeLineOf(args)
    if (assigneeLine) lines.push(assigneeLine)
    if (url) lines.push(`${labels.open}: ${url}`)
    return lines.join('\n')
  }

  private static assigneeLineOf(args: CalendarFeedAssigneeLineArgs): string | null {
    const { assignees, canWatchAssignees, labels } = args
    if (!canWatchAssignees) return assignees.mine ? labels.assigneeYou : null
    if (assignees.mine) {
      const others = assignees.total - 1
      return others > 0 ? labels.assigneesYouAndOthers.replace('{n}', String(others)) : labels.assigneeYou
    }
    return assignees.total > 0 ? labels.assigneesCount.replace('{n}', String(assignees.total)) : null
  }

  private static timingOf(task: CalendarFeedTaskRow): CalendarFeedEventTiming | null {
    const { startDate, endDate, startTime, endTime } = task
    if (startDate && endDate) {
      if (startTime && endTime) return CalendarFeedEventMapper.timedRange(task)
      const last = endDate > startDate ? endDate : startDate
      return CalendarFeedEventMapper.allDay({ first: startDate, last })
    }
    const date = startDate ?? endDate
    if (!date) return null
    const time = startDate ? startTime : endTime
    if (!time) return CalendarFeedEventMapper.allDay({ first: date, last: date })
    const start = CalendarFeedEventMapper.moment({ date, time })
    if (!start.isValid) return null
    return {
      kind: 'timed',
      start: start.toFormat(CalendarFeedEventMapper.MOMENT_FORMAT),
      end: start.plus({ minutes: CALENDAR_FEED_TIMED_DEFAULT_MINUTES }).toFormat(CalendarFeedEventMapper.MOMENT_FORMAT),
    }
  }

  private static timedRange(task: CalendarFeedTaskRow): CalendarFeedEventTiming | null {
    const start = CalendarFeedEventMapper.moment({ date: task.startDate ?? '', time: task.startTime ?? '' })
    const stated = CalendarFeedEventMapper.moment({ date: task.endDate ?? '', time: task.endTime ?? '' })
    if (!start.isValid || !stated.isValid) return null
    const end = stated > start ? stated : start.plus({ minutes: CALENDAR_FEED_TIMED_DEFAULT_MINUTES })
    return {
      kind: 'timed',
      start: start.toFormat(CalendarFeedEventMapper.MOMENT_FORMAT),
      end: end.toFormat(CalendarFeedEventMapper.MOMENT_FORMAT),
    }
  }

  private static allDay(args: CalendarFeedDayRangeArgs): CalendarFeedEventTiming | null {
    const first = DateTime.fromISO(args.first, { zone: 'utc' })
    const last = DateTime.fromISO(args.last, { zone: 'utc' })
    if (!first.isValid || !last.isValid) return null
    return {
      kind: 'allDay',
      start: first.toFormat(CalendarFeedEventMapper.DATE_FORMAT),
      end: last.plus({ days: 1 }).toFormat(CalendarFeedEventMapper.DATE_FORMAT),
    }
  }

  private static moment(args: CalendarFeedMomentArgs): DateTime {
    return DateTime.fromISO(`${args.date}T${args.time.slice(0, 5)}:00`, { zone: 'utc' })
  }
}
