import type { Client } from 'pg'
import type { TvApi } from '@/tv'
import type { CalendarFeedLocale } from '@/api/calendar-feed.types'
import type { Task } from '@/api/tasks.api.types'
import type { AuthTestContext, SessionUser } from './auth-test-helpers.types'

export type FeedHttpMethod = 'get' | 'post' | 'patch' | 'delete' | 'put' | 'head'

export type FeedManageArgs = {
  method: FeedHttpMethod
  /** appended to /module/calendar-feed */
  path?: string
  /** a raw Authorization value; no header at all when undefined */
  authorization?: string
  data?: unknown
  headers?: Record<string, string>
  params?: Record<string, string>
}

export type FeedEndpoint = {
  name: 'A1' | 'A2' | 'A3' | 'A4' | 'A5'
  method: FeedHttpMethod
  path: string
  data?: unknown
}

export type FeedIcsArgs = {
  /** an absolute feed URL as the API returns it, or a path starting with / */
  url: string
  method?: FeedHttpMethod
  headers?: Record<string, string>
}

export type FeedUser = SessionUser & {
  api: TvApi
}

export type FeedUserArgs = {
  ctx: AuthTestContext
  prefix: string
}

export type FeedEnableArgs = {
  user: SessionUser
  locale?: CalendarFeedLocale
}

export type FeedDbRow = {
  user_id: number
  token_hash: string | null
  token_encrypted: string | null
  token_created_at: Date | null
  last_accessed_at: Date | null
  scope: string
  include_completed: boolean
  locale: string
  created_at: Date
  updated_at: Date
}

export type FeedDbRowArgs = {
  db: Client
  userId: number
}

export type FeedBlockArgs = {
  db: Client
  userId: number
  block: 0 | 1
}

export type FeedParsedEvent = {
  uid: string
  summary: string
  description: string
  url: string | null
  /** the unfolded raw DTSTART line, e.g. DTSTART;VALUE=DATE:20260310 */
  dtstart: string
  dtend: string
  transp: string | null
  /** property names of the VEVENT in the order they appear */
  propertyNames: string[]
}

export type FeedParsed = {
  /** property names of the VCALENDAR, in order */
  calendarPropertyNames: string[]
  calendarProps: Record<string, string>
  events: FeedParsedEvent[]
  /** the unfolded content lines of the whole body */
  lines: string[]
  /** YYYY-MM-DD of the DTSTAMP the server stamped (UTC); null when there are no events */
  stampDay: string | null
}

export type FeedCreateTaskArgs = {
  api: TvApi
  goalId: number
  description: string
  patch?: Partial<Pick<Task, 'startDate' | 'endDate' | 'startTime' | 'endTime' | 'complete' | 'note' | 'sourceUrl' | 'priorityId' | 'parentId'>> & {
    amount?: number | string | null
    estimateValue?: number | string | null
  }
}

export type FeedAssignArgs = {
  /** a client allowed to manage users of the project */
  api: TvApi
  goalId: number
  taskId: number
  emails: string[]
}

export type FeedShareArgs = {
  ownerApi: TvApi
  goalId: number
  email: string
  /** 'editor' for the stock role, or a list of permission names for a custom role */
  role: 'editor' | string[]
}

export type FeedShared = {
  collabId: number
  roleId: number
}

export type FeedOAuthArgs = {
  db: Client
  user: SessionUser
}

export type FeedOAuthToken = {
  accessToken: string
  clientId: string
}

export type FeedPersonalOrg = {
  id: number
  slug: string
}

export type FeedUpdateArgs = {
  access: string
  data: Record<string, unknown>
}

export type FeedEventLookupArgs = {
  feed: FeedParsed
  taskId: number
}

export type FeedGoalArgs = {
  api: TvApi
  name: string
  organizationId?: number
}

export type FeedPermissionArgs = {
  api: TvApi
  name: string
}

export type FeedOAuthCleanupArgs = {
  db: Client
  clientIds: string[]
}

export type FeedWaitArgs = {
  check: () => Promise<boolean>
  timeoutMs?: number
}

export type FeedGoal = {
  id: number
  name: string
}
