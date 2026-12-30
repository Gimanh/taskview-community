import { type } from 'arktype'
import type { Request, Response } from 'express'
import type {
  WorkTimeBreaksSchemaTypeForSelect,
  WorkTimeSessionsSchemaTypeForSelect,
} from 'taskview-db-schemas'
import type { Database } from '../../modules/db'

export const WORK_TIME_NOTE_MAX_LENGTH = 500
export const WORK_TIME_MAX_BREAKS = 20
export const WORK_TIME_MAX_SESSION_MS = 24 * 60 * 60 * 1000
export const WORK_TIME_MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000
export const WORK_TIME_FUTURE_TOLERANCE_MS = 60 * 1000
export const WORK_TIME_AUTOSTOP_JOB = 'work-time-autostop'
export const WORK_TIME_REALTIME_EVENT = 'work-time.changed'

const IsoInstant = type('string').narrow((v, ctx) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) || !Number.isFinite(new Date(v).getTime())) {
    return ctx.mustBe('an ISO 8601 date and time')
  }
  return true
}).pipe((v) => new Date(v))

const Timezone = type('string').narrow((v, ctx) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v })
    return true
  } catch {
    return ctx.mustBe('a valid IANA timezone name')
  }
})

const Note = type('string | null').narrow((v, ctx) =>
  v === null || v.length <= WORK_TIME_NOTE_MAX_LENGTH ? true : ctx.mustBe(`at most ${WORK_TIME_NOTE_MAX_LENGTH} characters`),
)

const BreakInput = type({ startedAt: IsoInstant, endedAt: IsoInstant })

const BreakList = BreakInput.array().narrow((v, ctx) =>
  v.length <= WORK_TIME_MAX_BREAKS ? true : ctx.mustBe(`at most ${WORK_TIME_MAX_BREAKS} breaks`),
)

export const WorkTimeSettingsUpdateArkType = type({ enabled: 'boolean' })

export const WorkTimeRangeArkType = type({ from: IsoInstant, to: IsoInstant })

export const WorkTimeSessionCreateArkType = type({
  startedAt: IsoInstant,
  endedAt: IsoInstant,
  'note?': Note,
  'breaks?': BreakList,
})

export const WorkTimeSessionUpdateArkType = type({
  'startedAt?': IsoInstant,
  'endedAt?': IsoInstant,
  'note?': Note,
  'breaks?': BreakList,
})

export const WorkTimeMonthArkType = type({
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  timezone: Timezone,
})

export type WorkTimeBreakRange = { startedAt: Date; endedAt: Date }
export type WorkTimeSessionCreateInput = typeof WorkTimeSessionCreateArkType.infer
export type WorkTimeSessionUpdateInput = typeof WorkTimeSessionUpdateArkType.infer

export type WorkTimeSessionRow = WorkTimeSessionsSchemaTypeForSelect
export type WorkTimeBreakRow = WorkTimeBreaksSchemaTypeForSelect
export type WorkTimeSessionWithBreaks = { session: WorkTimeSessionRow; breaks: WorkTimeBreakRow[] }

export type WorkTimeErrorCode =
  | 'disabled'
  | 'not_found'
  | 'invalid'
  | 'already_working'
  | 'not_working'
  | 'already_on_break'
  | 'not_on_break'
  | 'overlap'
  | 'locked'

export type WorkTimeResult<T> = { ok: true; data: T } | { ok: false; code: WorkTimeErrorCode; message?: string }

export type WorkTimeAction =
  | 'clock_in'
  | 'break_start'
  | 'break_end'
  | 'clock_out'
  | 'created'
  | 'updated'
  | 'deleted'
  | 'auto_stopped'

export type WorkTimeChangedEvent = {
  organizationId: number
  userId: number
  sessionId: number
  action: WorkTimeAction
}

export type WorkTimeMemberArgs = { organizationId: number; userId: number }
export type WorkTimeUpdateSettingsArgs = WorkTimeMemberArgs & { enabled: boolean }
export type WorkTimeRangeArgs = WorkTimeMemberArgs & { from: Date; to: Date }
export type WorkTimeCreateSessionArgs = WorkTimeMemberArgs & { input: WorkTimeSessionCreateInput }
export type WorkTimeUpdateSessionArgs = WorkTimeMemberArgs & { sessionId: number; input: WorkTimeSessionUpdateInput }
export type WorkTimeSessionArgs = WorkTimeMemberArgs & { sessionId: number }
export type WorkTimeMonthArgs = WorkTimeMemberArgs & { month: string; timezone: string }
export type WorkTimeCsvFile = { name: string; content: string }

export type WorkTimeTransaction = Parameters<Parameters<Database['dbDrizzle']['transaction']>[0]>[0]
export type WorkTimeInTxArgs = { tx: WorkTimeTransaction }
export type WorkTimeMemberInTxArgs = WorkTimeInTxArgs & WorkTimeMemberArgs
export type WorkTimeSessionInTxArgs = WorkTimeInTxArgs & { sessionId: number }
export type WorkTimeOverlapArgs = WorkTimeMemberInTxArgs & { startedAt: Date; endedAt: Date; excludeSessionId: number | null }
export type WorkTimeInsertSessionArgs = WorkTimeMemberInTxArgs & {
  startedAt: Date
  endedAt: Date
  note: string | null
  breaks: WorkTimeBreakRange[]
}
export type WorkTimeUpdateSessionRowArgs = WorkTimeSessionInTxArgs & {
  startedAt: Date
  endedAt: Date | null
  note: string | null
  breaks: WorkTimeBreakRange[] | null
}
export type WorkTimeStampArgs = WorkTimeMemberInTxArgs & { at: Date }
export type WorkTimeBreakStampArgs = WorkTimeSessionInTxArgs & { at: Date }
export type WorkTimeUserLockArgs = WorkTimeInTxArgs & { userId: number }
export type WorkTimeOpenSessionArgs = WorkTimeMemberArgs & { tx?: WorkTimeTransaction }
export type WorkTimeFindSessionArgs = WorkTimeSessionArgs & { tx?: WorkTimeTransaction }
export type WorkTimeInsertBreaksArgs = WorkTimeSessionInTxArgs & { breaks: WorkTimeBreakRange[] }
export type WorkTimeAttachBreaksArgs = { sessions: WorkTimeSessionRow[]; tx?: WorkTimeTransaction }
export type WorkTimeAutoStopped = { id: number; organizationId: number; userId: number }
export type WorkTimeStopAtArgs = { tx: WorkTimeTransaction; sessionId: number; endedAt: Date }
export type WorkTimeSaveSettingsArgs = { tx: WorkTimeTransaction; organizationId: number; enabled: boolean; updatedBy: number }
export type WorkTimeOrganizationTxArgs = { tx: WorkTimeTransaction; organizationId: number }
export type WorkTimeStopRunningArgs = WorkTimeOrganizationTxArgs & { at: Date }
export type WorkTimeSessionsInRangeArgs = WorkTimeMemberArgs & { from: Date; to: Date }
export type WorkTimeSessionsStartedInArgs = WorkTimeMemberArgs & { from: Date; to: Date }

export type WorkTimeBreakCheckArgs = { breaks: WorkTimeBreakRange[]; startedAt: Date; endedAt: Date }
export type WorkTimeRangeCheckArgs = { startedAt: Date; endedAt: Date; now: Date }
export type WorkTimeStartCheckArgs = { startedAt: Date; now: Date }
export type WorkTimeRangeLimitArgs = { from: Date; to: Date }
export type WorkTimePresentArgs = { item: WorkTimeSessionWithBreaks; now: Date }
export type WorkTimeMonthRange = { from: Date; to: Date }
export type WorkTimeMonthRangeArgs = { month: string; timezone: string }
export type WorkTimeZonedArgs = { date: Date; timezone: string }
export type WorkTimeMonthBuildArgs = WorkTimeMonthRangeArgs & { items: WorkTimeSessionWithBreaks[]; now: Date }
export type WorkTimeCsvArgs = WorkTimeMonthBuildArgs
export type WorkTimeCsvCell = string | number | null

export type WorkTimeHandler = (req: Request, res: Response) => Promise<unknown>
export type WorkTimeChanged = { member: WorkTimeMemberArgs; sessionId: number; action: WorkTimeAction }
export type WorkTimePlanArgs = { current: WorkTimeSessionWithBreaks; args: WorkTimeUpdateSessionArgs }
export type WorkTimePlannedUpdate = { startedAt: Date; endedAt: Date | null; breaks: WorkTimeBreakRange[] | null }
export type WorkTimeStatusArgs = { enabled: boolean; open: WorkTimeSessionWithBreaks | null }

export type WorkTimeEditCheckArgs = {
  organizationId: number
  userId: number
  action: 'create' | 'update' | 'delete'
  startedAt: Date
  endedAt: Date | null
}
export type WorkTimeEditCheck = (args: WorkTimeEditCheckArgs) => Promise<string | null>
