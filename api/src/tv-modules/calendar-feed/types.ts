import { type } from 'arktype'
import {
  CALENDAR_FEED_LOCALES,
  CALENDAR_FEED_SCOPES,
  type CalendarFeedLocale,
  type CalendarFeedScope,
  type CalendarFeedState,
} from 'taskview-api'
import type { CalendarFeedsSchemaTypeForInsert, CalendarFeedsSchemaTypeForSelect } from 'taskview-db-schemas'
import type { Response } from 'express'
import type { AppUser } from '../../core/AppUser'

export const CALENDAR_FEED_TOKEN_PREFIX = 'tvc_'
export const CALENDAR_FEED_TOKEN_BYTES = 32
export const CALENDAR_FEED_FILE_SUFFIX = '.ics'
const CALENDAR_FEED_TOKEN_SOURCE = `${CALENDAR_FEED_TOKEN_PREFIX}[0-9a-f]{${CALENDAR_FEED_TOKEN_BYTES * 2}}`
export const CALENDAR_FEED_TOKEN_PATTERN = new RegExp(`^${CALENDAR_FEED_TOKEN_SOURCE}$`)
export const CALENDAR_FEED_FILE_PATTERN = new RegExp(`^${CALENDAR_FEED_TOKEN_SOURCE}\\${CALENDAR_FEED_FILE_SUFFIX}$`)
export const CALENDAR_FEED_ENCRYPTION_KEY_PATTERN = /^[0-9a-f]{64}$/i
export const CALENDAR_FEED_WINDOW_PAST_DAYS = 30
export const CALENDAR_FEED_WINDOW_FUTURE_DAYS = 365
export const CALENDAR_FEED_MAX_EVENTS = 2000
export const CALENDAR_FEED_TEXT_MAX_CHARS = 255
export const CALENDAR_FEED_TIMED_DEFAULT_MINUTES = 60
export const CALENDAR_FEED_TOUCH_INTERVAL_MINUTES = 5
export const CALENDAR_FEED_ICS_PATH = '/module/calendar-feed/ics'
export const CALENDAR_FEED_UID_FALLBACK_HOST = 'taskview'
export const CALENDAR_FEED_COMPLETED_PREFIX = '✓ '
export const CALENDAR_FEED_CALENDAR_NAME = 'TaskView'
export const CALENDAR_FEED_PRODID = '-//TaskView//Calendar Feed//EN'
export const CALENDAR_FEED_REFRESH_INTERVAL = 'PT1H'
export const CALENDAR_FEED_LINE_MAX_OCTETS = 75
export const CALENDAR_FEED_FILE_NAME = 'taskview.ics'
export const CALENDAR_FEED_NOT_FOUND_BODY = 'Not found'
export const CALENDAR_FEED_FAILED_BODY = 'Internal Server Error'
export const CALENDAR_FEED_ENCRYPTION_UNAVAILABLE_BODY = 'encryption_not_configured'
export const CALENDAR_FEED_LOCALS_KEY = 'calendarFeedLookup'

export const CalendarFeedCreateArkType = type({
  locale: type.enumerated(...CALENDAR_FEED_LOCALES),
})

export const CalendarFeedUpdateArkType = type({
  'scope?': type.enumerated(...CALENDAR_FEED_SCOPES),
  'includeCompleted?': 'boolean',
  'locale?': type.enumerated(...CALENDAR_FEED_LOCALES),
}).narrow(
  (data, ctx) =>
    data.scope !== undefined ||
    data.includeCompleted !== undefined ||
    data.locale !== undefined ||
    ctx.mustBe('an object with at least one of scope, includeCompleted, locale')
)

export const CalendarFeedFileArkType = type({
  file: CALENDAR_FEED_FILE_PATTERN,
})

export type CalendarFeedRow = CalendarFeedsSchemaTypeForSelect

export type CalendarFeedFailureCode = 'conflict' | 'not_found' | 'encryption_unavailable'

export type CalendarFeedMutationResult =
  | { ok: true; state: CalendarFeedState }
  | { ok: false; code: CalendarFeedFailureCode }

export type CalendarFeedEnableArgs = {
  userId: number
  tokenHash: string
  tokenEncrypted: string
  locale: CalendarFeedLocale
}

export type CalendarFeedRotateArgs = {
  userId: number
  tokenHash: string
  tokenEncrypted: string
}

export type CalendarFeedSettingsArgs = {
  userId: number
  scope?: CalendarFeedScope
  includeCompleted?: boolean
  locale?: CalendarFeedLocale
}

export type CalendarFeedSettingsValues = Partial<
  Pick<CalendarFeedsSchemaTypeForInsert, 'scope' | 'includeCompleted' | 'locale' | 'updatedAt'>
>

export type CalendarFeedTouchArgs = {
  userId: number
  tokenHash: string
}

export type CalendarFeedStateArgs = {
  userId: number
  baseUrl: string
}

export type CalendarFeedCreateArgs = CalendarFeedStateArgs & {
  locale: CalendarFeedLocale
}

export type CalendarFeedUpdateArgs = CalendarFeedStateArgs & {
  scope?: CalendarFeedScope
  includeCompleted?: boolean
  locale?: CalendarFeedLocale
}

export type CalendarFeedSecret = {
  token: string
  tokenHash: string
  tokenEncrypted: string
}

export type CalendarFeedStateBuildArgs = {
  row: CalendarFeedRow | null
  baseUrl: string
  token: string | null
}

export type CalendarFeedUrlArgs = {
  baseUrl: string
  token: string
}

export type CalendarFeedRevealArgs = {
  encrypted: string
  hash: string
}

export type CalendarFeedOwner = {
  userId: number
  scope: CalendarFeedScope
  includeCompleted: boolean
  locale: CalendarFeedLocale
}

export type CalendarFeedTasksArgs = {
  goalIds: number[]
  subtaskGoalIds: number[]
  from: string
  to: string
  today: string
  includeCompleted: boolean
  assigneeEmail: string | null
  limit: number
}

export type CalendarFeedTaskRow = {
  id: number
  goalId: number
  description: string | null
  startDate: string | null
  endDate: string | null
  startTime: string | null
  endTime: string | null
  complete: boolean | null
  goalName: string | null
  orgSlug: string | null
  parentDescription: string | null
}

export type CalendarFeedAssigneeCountsArgs = {
  taskIds: number[]
  email: string
}

export type CalendarFeedAssigneeCount = {
  taskId: number
  total: number
  mine: number
}

export type CalendarFeedAssignees = {
  total: number
  mine: boolean
}

export type CalendarFeedLabelSet = {
  project: string
  assigneeYou: string
  assigneesYouAndOthers: string
  assigneesCount: string
  open: string
  untitled: string
  subtaskOf: string
}

export type CalendarFeedMapArgs = {
  task: CalendarFeedTaskRow
  uidHost: string
  assignees: CalendarFeedAssignees
  canWatchAssignees: boolean
  labels: CalendarFeedLabelSet
}

export type CalendarFeedDescriptionArgs = CalendarFeedMapArgs & {
  url: string | null
}

export type CalendarFeedAssigneeLineArgs = {
  assignees: CalendarFeedAssignees
  canWatchAssignees: boolean
  labels: CalendarFeedLabelSet
}

export type CalendarFeedMomentArgs = {
  date: string
  time: string
}

export type CalendarFeedDayRangeArgs = {
  first: string
  last: string
}

export type CalendarFeedEventTiming =
  | { kind: 'allDay'; start: string; end: string }
  | { kind: 'timed'; start: string; end: string }

export type CalendarFeedEvent = {
  uid: string
  summary: string
  description: string
  url: string | null
  timing: CalendarFeedEventTiming
}

export type CalendarFeedWriteArgs = {
  events: CalendarFeedEvent[]
  now: Date
}

export type CalendarFeedEventLinesArgs = {
  event: CalendarFeedEvent
  stamp: string
}

export type CalendarFeedWindow = {
  today: string
  from: string
  to: string
}

export type CalendarFeedEventsArgs = {
  owner: CalendarFeedOwner
  user: AppUser
  now: Date
}

export type CalendarFeedOwnerLookup = {
  tokenHash: string
  owner: CalendarFeedOwner
}

export type CalendarFeedRenderArgs = {
  token: string
  known: CalendarFeedOwnerLookup | null
}

export type CalendarFeedReplyArgs = {
  res: Response
  result: CalendarFeedMutationResult | null
}

export type CalendarFeedRememberArgs = {
  res: Response
  lookup: CalendarFeedOwnerLookup
}
