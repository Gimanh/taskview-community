import type { CalendarFeedLocale } from 'taskview-api'
import type { CalendarFeedEvent } from '../types'

export type CalendarFeedSpecTaskRow = {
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

export type CalendarFeedSpecCounts = {
  total: number
  mine: boolean
}

export type CalendarFeedSpecMapArgs = {
  task?: Partial<CalendarFeedSpecTaskRow>
  counts?: CalendarFeedSpecCounts | null
  canWatchAssignees?: boolean
  locale?: CalendarFeedLocale
  uidHost?: string
}

export type CalendarFeedSpecWriteArgs = {
  events: CalendarFeedEvent[]
  now?: Date
}

export type CalendarFeedSpecTextOverride = {
  summary?: string
  description?: string
}

export type CalendarFeedSpecDates = {
  start: string
  end: string
  transparent: boolean
}
