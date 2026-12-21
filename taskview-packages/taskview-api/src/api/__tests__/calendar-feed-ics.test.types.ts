import type { TvApi } from '@/tv'
import type { CalendarFeedLocale, CalendarFeedScope } from '@/api/calendar-feed.types'
import type { FeedPersonalOrg, FeedUser } from './calendar-feed-test-helpers.types'

export type IcsScenarioArgs = {
  prefix?: string
  scope?: CalendarFeedScope
  includeCompleted?: boolean
  locale?: CalendarFeedLocale
}

export type IcsScenario = {
  user: FeedUser
  org: FeedPersonalOrg
  url: string
}

export type IcsDateShapeCase = {
  name: string
  patch: {
    startDate?: string
    endDate?: string
    startTime?: string
    endTime?: string
  }
  dtstart: string
  dtend: string
}

export type IcsWindowCase = {
  name: string
  start: number | null
  end: number | null
  inFeed: boolean
}

export type IcsInsertTaskArgs = {
  goalId: number
  ownerId: number
  description: string | null
  endDate: string
  sourceUrl?: string
  complete?: boolean | null
}

export type IcsLinkArgs = {
  slug: string
  goalId: number
  taskId: number
}

export type IcsOrgCleanup = {
  api: TvApi
  id: number
}

export type IcsWellFormedArgs = {
  body: string
  eventCount: number
}
