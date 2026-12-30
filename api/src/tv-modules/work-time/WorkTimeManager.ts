import type { WorkTimeMonth, WorkTimeSession, WorkTimeSettings, WorkTimeStatus } from 'taskview-api'
import { eventBus } from '../../core/EventBus'
import { WorkTimeCalendar } from './WorkTimeCalendar'
import { WorkTimeCsv } from './WorkTimeCsv'
import { WorkTimeEditPolicy } from './WorkTimeEditPolicy'
import { WorkTimePresenter } from './WorkTimePresenter'
import { WorkTimeRepository } from './WorkTimeRepository'
import { WorkTimeRules } from './WorkTimeRules'
import type {
  WorkTimeChanged,
  WorkTimeCreateSessionArgs,
  WorkTimeCsvFile,
  WorkTimeErrorCode,
  WorkTimeMemberArgs,
  WorkTimeMonthArgs,
  WorkTimePlanArgs,
  WorkTimePlannedUpdate,
  WorkTimeRangeArgs,
  WorkTimeResult,
  WorkTimeSessionArgs,
  WorkTimeSessionWithBreaks,
  WorkTimeStatusArgs,
  WorkTimeUpdateSessionArgs,
  WorkTimeUpdateSettingsArgs,
} from './types'

export class WorkTimeManager {
  private static sharedInstance: WorkTimeManager | null = null
  private readonly repository = new WorkTimeRepository()

  static instance(): WorkTimeManager {
    if (!WorkTimeManager.sharedInstance) WorkTimeManager.sharedInstance = new WorkTimeManager()
    return WorkTimeManager.sharedInstance
  }

  async settings(organizationId: number): Promise<WorkTimeSettings> {
    const row = await this.repository.getSettings(organizationId)
    return { organizationId, enabled: row?.enabled ?? false }
  }

  async updateSettings(args: WorkTimeUpdateSettingsArgs): Promise<WorkTimeSettings> {
    const outcome = await this.repository.transaction(async (tx) => {
      const row = await this.repository.saveSettings({ tx, organizationId: args.organizationId, enabled: args.enabled, updatedBy: args.userId })
      const stopped = row.enabled ? [] : await this.repository.stopRunning({ tx, organizationId: args.organizationId, at: new Date() })
      return { row, stopped }
    })
    for (const session of outcome.stopped) {
      this.emit({ member: { organizationId: session.organizationId, userId: session.userId }, sessionId: session.id, action: 'auto_stopped' })
    }
    return { organizationId: outcome.row.organizationId, enabled: outcome.row.enabled }
  }

  async status(args: WorkTimeMemberArgs): Promise<WorkTimeStatus> {
    const [settings, open] = await Promise.all([this.settings(args.organizationId), this.repository.findOpenSession(args)])
    return this.toStatus({ enabled: settings.enabled, open })
  }

  async clockIn(args: WorkTimeMemberArgs): Promise<WorkTimeResult<WorkTimeStatus>> {
    const outcome = await this.repository.transaction(async (tx) => {
      if (!(await this.repository.isEnabledLocked({ tx, organizationId: args.organizationId }))) return 'disabled' as const
      await this.repository.lockUser({ tx, userId: args.userId })
      if (await this.repository.findOpenSession({ ...args, tx })) return 'already_working' as const
      const row = await this.repository.insertClockIn({ ...args, tx, at: new Date() })
      return row === 'conflict' ? ('already_working' as const) : row.id
    })
    if (typeof outcome === 'string') return this.fail(outcome)
    return this.afterClockChange({ member: args, sessionId: outcome, action: 'clock_in' })
  }

  async startBreak(args: WorkTimeMemberArgs): Promise<WorkTimeResult<WorkTimeStatus>> {
    const outcome = await this.repository.transaction(async (tx) => {
      if (!(await this.repository.isEnabledLocked({ tx, organizationId: args.organizationId }))) return 'disabled' as const
      await this.repository.lockUser({ tx, userId: args.userId })
      const open = await this.repository.findOpenSession({ ...args, tx })
      if (!open) return 'not_working' as const
      if (open.breaks.some((item) => item.endedAt === null)) return 'already_on_break' as const
      const row = await this.repository.insertBreak({ tx, sessionId: open.session.id, at: new Date() })
      return row === 'conflict' ? ('already_on_break' as const) : open.session.id
    })
    if (typeof outcome === 'string') return this.fail(outcome)
    return this.afterClockChange({ member: args, sessionId: outcome, action: 'break_start' })
  }

  async endBreak(args: WorkTimeMemberArgs): Promise<WorkTimeResult<WorkTimeStatus>> {
    const outcome = await this.repository.transaction(async (tx) => {
      if (!(await this.repository.isEnabledLocked({ tx, organizationId: args.organizationId }))) return 'disabled' as const
      await this.repository.lockUser({ tx, userId: args.userId })
      const open = await this.repository.findOpenSession({ ...args, tx })
      if (!open) return 'not_working' as const
      const ended = await this.repository.endOpenBreak({ tx, sessionId: open.session.id, at: new Date() })
      return ended ? open.session.id : ('not_on_break' as const)
    })
    if (typeof outcome === 'string') return this.fail(outcome)
    return this.afterClockChange({ member: args, sessionId: outcome, action: 'break_end' })
  }

  async clockOut(args: WorkTimeMemberArgs): Promise<WorkTimeResult<WorkTimeStatus>> {
    const outcome = await this.repository.transaction(async (tx) => {
      if (!(await this.repository.isEnabledLocked({ tx, organizationId: args.organizationId }))) return 'disabled' as const
      await this.repository.lockUser({ tx, userId: args.userId })
      const open = await this.repository.findOpenSession({ ...args, tx })
      if (!open) return 'not_working' as const
      const at = new Date()
      await this.repository.endOpenBreak({ tx, sessionId: open.session.id, at })
      const closed = await this.repository.closeSession({ tx, sessionId: open.session.id, at })
      return closed ? closed.id : ('not_working' as const)
    })
    if (typeof outcome === 'string') return this.fail(outcome)
    return this.afterClockChange({ member: args, sessionId: outcome, action: 'clock_out' })
  }

  async sessions(args: WorkTimeRangeArgs): Promise<WorkTimeResult<WorkTimeSession[]>> {
    const rangeError = WorkTimeRules.rangeError(args)
    if (rangeError) return this.fail('invalid', rangeError)
    const items = await this.repository.sessionsInRange(args)
    const now = new Date()
    return this.ok(items.map((item) => WorkTimePresenter.session({ item, now })))
  }

  async createSession(args: WorkTimeCreateSessionArgs): Promise<WorkTimeResult<WorkTimeSession>> {
    if (!(await this.isEnabled(args.organizationId))) return this.fail('disabled')
    const { startedAt, endedAt } = args.input
    const breaks = args.input.breaks ?? []
    const now = new Date()
    const invalid =
      WorkTimeRules.sessionRangeError({ startedAt, endedAt, now }) ?? WorkTimeRules.breaksError({ breaks, startedAt, endedAt })
    if (invalid) return this.fail('invalid', invalid)
    const refusal = await WorkTimeEditPolicy.refusal({ ...this.member(args), action: 'create', startedAt, endedAt })
    if (refusal) return this.fail('locked', refusal)

    const outcome = await this.repository.transaction(async (tx) => {
      await this.repository.lockUser({ tx, userId: args.userId })
      if (await this.repository.hasOverlap({ ...this.member(args), tx, startedAt, endedAt, excludeSessionId: null })) return null
      const row = await this.repository.insertManual({
        ...this.member(args),
        tx,
        startedAt,
        endedAt,
        note: this.cleanNote(args.input.note),
        breaks: WorkTimeRules.sortBreaks(breaks),
      })
      return this.repository.findSession({ ...this.member(args), tx, sessionId: row.id })
    })
    if (!outcome) return this.fail('overlap', 'the session overlaps another session')
    this.emit({ member: this.member(args), sessionId: outcome.session.id, action: 'created' })
    return this.ok(WorkTimePresenter.session({ item: outcome, now: new Date() }))
  }

  async updateSession(args: WorkTimeUpdateSessionArgs): Promise<WorkTimeResult<WorkTimeSession>> {
    if (!(await this.isEnabled(args.organizationId))) return this.fail('disabled')
    const outcome = await this.repository.transaction(async (tx): Promise<WorkTimeResult<WorkTimeSessionWithBreaks>> => {
      await this.repository.lockUser({ tx, userId: args.userId })
      const current = await this.repository.findSession({ ...this.member(args), tx, sessionId: args.sessionId })
      if (!current) return this.fail('not_found')

      const planned = this.plannedUpdate({ current, args })
      if (!planned.ok) return planned
      const { startedAt, endedAt, breaks } = planned.data

      for (const range of [current.session, { startedAt, endedAt }]) {
        const refusal = await WorkTimeEditPolicy.refusal({
          ...this.member(args),
          action: 'update',
          startedAt: range.startedAt,
          endedAt: range.endedAt,
        })
        if (refusal) return this.fail('locked', refusal)
      }

      const overlapEnd = endedAt ?? new Date()
      if (await this.repository.hasOverlap({ ...this.member(args), tx, startedAt, endedAt: overlapEnd, excludeSessionId: args.sessionId })) {
        return this.fail('overlap', 'the session overlaps another session')
      }
      await this.repository.updateSessionRow({
        tx,
        sessionId: args.sessionId,
        startedAt,
        endedAt,
        note: args.input.note === undefined ? current.session.note : this.cleanNote(args.input.note),
        breaks,
      })
      const updated = await this.repository.findSession({ ...this.member(args), tx, sessionId: args.sessionId })
      return updated ? this.ok(updated) : this.fail('not_found')
    })
    if (!outcome.ok) return outcome
    this.emit({ member: this.member(args), sessionId: args.sessionId, action: 'updated' })
    return this.ok(WorkTimePresenter.session({ item: outcome.data, now: new Date() }))
  }

  async deleteSession(args: WorkTimeSessionArgs): Promise<WorkTimeResult<{ deleted: true }>> {
    if (!(await this.isEnabled(args.organizationId))) return this.fail('disabled')
    const outcome = await this.repository.transaction(async (tx): Promise<WorkTimeResult<{ deleted: true }>> => {
      await this.repository.lockUser({ tx, userId: args.userId })
      const current = await this.repository.findSession({ ...this.member(args), tx, sessionId: args.sessionId })
      if (!current) return this.fail('not_found')
      const refusal = await WorkTimeEditPolicy.refusal({
        ...this.member(args),
        action: 'delete',
        startedAt: current.session.startedAt,
        endedAt: current.session.endedAt,
      })
      if (refusal) return this.fail('locked', refusal)
      return (await this.repository.deleteSession({ tx, sessionId: args.sessionId })) ? this.ok({ deleted: true }) : this.fail('not_found')
    })
    if (outcome.ok) this.emit({ member: this.member(args), sessionId: args.sessionId, action: 'deleted' })
    return outcome
  }

  async month(args: WorkTimeMonthArgs): Promise<WorkTimeMonth> {
    const items = await this.monthItems(args)
    return WorkTimePresenter.month({ month: args.month, timezone: args.timezone, items, now: new Date() })
  }

  async csv(args: WorkTimeMonthArgs): Promise<WorkTimeCsvFile> {
    const items = await this.monthItems(args)
    return WorkTimeCsv.build({ month: args.month, timezone: args.timezone, items, now: new Date() })
  }

  private monthItems(args: WorkTimeMonthArgs): Promise<WorkTimeSessionWithBreaks[]> {
    const range = WorkTimeCalendar.monthRange(args)
    return this.repository.sessionsStartedIn({ ...this.member(args), from: range.from, to: range.to })
  }

  // A running session keeps running: only its start and note change; it ends with clock out
  private plannedUpdate(args: WorkTimePlanArgs): WorkTimeResult<WorkTimePlannedUpdate> {
    const { current } = args
    const input = args.args.input
    const now = new Date()
    const startedAt = input.startedAt ?? current.session.startedAt

    if (current.session.endedAt === null) {
      if (input.endedAt !== undefined || input.breaks !== undefined) {
        return this.fail('invalid', 'a running session changes only its start and note; end it with clock out')
      }
      const invalid =
        WorkTimeRules.startError({ startedAt, now }) ??
        (current.breaks.some((item) => item.startedAt.getTime() < startedAt.getTime()) ? 'breaks must lie inside the session' : null)
      return invalid ? this.fail('invalid', invalid) : this.ok({ startedAt, endedAt: null, breaks: null })
    }

    const endedAt = input.endedAt ?? current.session.endedAt
    const breaks = input.breaks ?? current.breaks.map((item) => ({ startedAt: item.startedAt, endedAt: item.endedAt ?? endedAt }))
    const invalid = WorkTimeRules.sessionRangeError({ startedAt, endedAt, now }) ?? WorkTimeRules.breaksError({ breaks, startedAt, endedAt })
    if (invalid) return this.fail('invalid', invalid)
    return this.ok({ startedAt, endedAt, breaks: input.breaks === undefined ? null : WorkTimeRules.sortBreaks(input.breaks) })
  }

  private async afterClockChange(changed: WorkTimeChanged): Promise<WorkTimeResult<WorkTimeStatus>> {
    this.emit(changed)
    return this.ok(await this.status(changed.member))
  }

  private emit(changed: WorkTimeChanged): void {
    eventBus.emit('work-time.changed', {
      organizationId: changed.member.organizationId,
      userId: changed.member.userId,
      sessionId: changed.sessionId,
      action: changed.action,
    })
  }

  private toStatus(args: WorkTimeStatusArgs): WorkTimeStatus {
    if (!args.open) return { enabled: args.enabled, state: 'off', session: null }
    const onBreak = args.open.breaks.some((item) => item.endedAt === null)
    return {
      enabled: args.enabled,
      state: onBreak ? 'on_break' : 'working',
      session: WorkTimePresenter.session({ item: args.open, now: new Date() }),
    }
  }

  private async isEnabled(organizationId: number): Promise<boolean> {
    return (await this.settings(organizationId)).enabled
  }

  private member(args: WorkTimeMemberArgs): WorkTimeMemberArgs {
    return { organizationId: args.organizationId, userId: args.userId }
  }

  private cleanNote(note: string | null | undefined): string | null {
    const trimmed = note?.trim() ?? ''
    return trimmed === '' ? null : trimmed
  }

  private ok<T>(data: T): WorkTimeResult<T> {
    return { ok: true, data }
  }

  private fail<T>(code: WorkTimeErrorCode, message?: string): WorkTimeResult<T> {
    return { ok: false, code, message }
  }
}
