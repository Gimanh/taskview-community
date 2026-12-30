import type { Ref, ShallowRef } from 'vue'
import type { CalendarDate, Time } from '@internationalized/date'
import type { WorkTimeBreakInput, WorkTimeMonth, WorkTimeSession, WorkTimeStatus } from 'taskview-api'

export type WorkTimeErrorKey =
  | 'disabled'
  | 'not_found'
  | 'invalid'
  | 'already_working'
  | 'not_working'
  | 'already_on_break'
  | 'not_on_break'
  | 'overlap'
  | 'locked'
  | 'forbidden'
  | 'failed'

export type WorkTimeOutcome = { ok: true } | { ok: false; error: WorkTimeErrorKey; message: string | null }

export type WorkTimeClockAction = 'clockIn' | 'startBreak' | 'endBreak' | 'clockOut'

export type WorkTimeStoreState = {
  organizationId: number | null
  status: WorkTimeStatus | null
  pendingAction: WorkTimeClockAction | null
  day: string
  sessions: WorkTimeSession[]
  dayLoaded: boolean
  loadingDay: boolean
  month: WorkTimeMonth | null
  loadingMonth: boolean
}

export type WorkTimeSessionPayload = {
  startedAt: string
  endedAt: string
  note: string | null
  breaks: WorkTimeBreakInput[]
}

export type WorkTimeSaveArgs = {
  sessionId: number | null
  payload: WorkTimeSessionPayload
}

export type WorkTimeRunningPayload = {
  startedAt: string
  note: string | null
}

export type WorkTimeSettingsArgs = {
  organizationId: number
  enabled: boolean
}

export type WorkTimeRunningSaveArgs = {
  sessionId: number
  payload: WorkTimeRunningPayload
}

export type WorkTimeDayRange = {
  from: string
  to: string
}

export type WorkTimeShiftMonthArgs = {
  month: string
  delta: number
}

export type WorkTimeInstantArgs = {
  day: string
  time: string
  after?: Date
}

export type WorkTimeBreakDraft = {
  key: number
  start: string
  end: string
  startedAt: string | null
  endedAt: string | null
}

export type WorkTimeBreakField = 'start' | 'end'

export type WorkTimeBreakUpdate = {
  key: number
  field: WorkTimeBreakField
  value: unknown
}

export type WorkTimeView = 'day' | 'month'

export type WorkTimeDraftArgs = {
  date: ShallowRef<CalendarDate>
  start: ShallowRef<Time | undefined>
  end: ShallowRef<Time | undefined>
  breaks: Ref<WorkTimeBreakDraft[]>
  running: boolean
  original: WorkTimeDraftOriginal | null
}

export type WorkTimeDraftOriginal = {
  startedAt: string
  endedAt: string | null
}

export type WorkTimeDraftPickArgs = {
  original: string | null
  time: string
  compute: () => Date
}

export type WorkTimeDraftRanges = {
  startedAt: Date
  endedAt: Date | null
  breaks: { startedAt: Date; endedAt: Date }[] | null
}

export type WorkTimeDraftError = 'missingTime' | 'sameTime' | 'future' | 'tooLong' | 'breakIncomplete' | 'breakEmpty' | 'breakOutside' | 'breakOverlap'

export type WorkTimeBuiltDraft = {
  startedAt: string
  endedAt: string
  breaks: WorkTimeBreakInput[]
}
