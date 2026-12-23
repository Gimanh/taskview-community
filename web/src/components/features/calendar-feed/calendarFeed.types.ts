import type { CalendarFeedScope, CalendarFeedState } from 'taskview-api'
import type { CalendarFeedProvider } from './calendarFeed.helpers.types'

export type CalendarFeedPending = 'create' | 'regenerate' | 'turnOff' | 'settings'

export type CalendarFeedStoreState = {
  feed: CalendarFeedState | null
  loading: boolean
  loadError: boolean
  pending: CalendarFeedPending | null
}

export type CalendarFeedRunArgs = {
  pending: CalendarFeedPending
  call: () => Promise<CalendarFeedState>
}

export type CalendarFeedOutcome = 'ok' | 'busy' | 'conflict' | 'notFound' | 'encryptionUnavailable' | 'failed'

export type CalendarFeedDangerAction = 'regenerate' | 'turnOff'

export type CalendarFeedOption = 'scope' | 'includeCompleted'

export type CalendarFeedScopeItem = {
  value: CalendarFeedScope
  label: string
  description: string
}

export type CalendarFeedOptionsChange = { scope: CalendarFeedScope } | { includeCompleted: boolean }

export type CalendarFeedInstructionAction = {
  label: string
  open: () => void
}

export type CalendarFeedInstructionTab = {
  value: CalendarFeedProvider
  label: string
  steps: string[]
  texts: string[]
  note?: string
  action?: CalendarFeedInstructionAction
}
