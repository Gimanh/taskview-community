import type { WorkTimeMonth, WorkTimeMonthDay, WorkTimeSession } from 'taskview-api'
import { WorkTimeCalendar } from './WorkTimeCalendar'
import type { WorkTimeMonthBuildArgs, WorkTimePresentArgs } from './types'

export class WorkTimePresenter {
  static session(args: WorkTimePresentArgs): WorkTimeSession {
    const { session, breaks } = args.item
    const now = args.now.getTime()
    const sessionEnd = session.endedAt?.getTime() ?? now
    const breakSeconds = breaks.reduce((sum, item) => {
      const end = Math.min(item.endedAt?.getTime() ?? now, sessionEnd)
      return sum + Math.max(0, Math.round((end - item.startedAt.getTime()) / 1000))
    }, 0)
    const totalSeconds = Math.max(0, Math.round((sessionEnd - session.startedAt.getTime()) / 1000))
    return {
      id: session.id,
      organizationId: session.organizationId,
      userId: session.userId,
      startedAt: session.startedAt.toISOString(),
      endedAt: session.endedAt?.toISOString() ?? null,
      source: session.source,
      note: session.note,
      autoStopped: session.autoStopped,
      editedAt: session.editedAt?.toISOString() ?? null,
      breaks: [...breaks]
        .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
        .map((item) => ({ id: item.id, startedAt: item.startedAt.toISOString(), endedAt: item.endedAt?.toISOString() ?? null })),
      breakSeconds,
      workedSeconds: Math.max(0, totalSeconds - breakSeconds),
    }
  }

  static month(args: WorkTimeMonthBuildArgs): WorkTimeMonth {
    const days = new Map<string, WorkTimeMonthDay>(
      WorkTimeCalendar.monthDays(args).map((day) => [day, { day, sessionsCount: 0, breakSeconds: 0, workedSeconds: 0 }]),
    )
    for (const item of args.items) {
      const day = days.get(WorkTimeCalendar.day({ date: item.session.startedAt, timezone: args.timezone }))
      if (!day) continue
      const presented = WorkTimePresenter.session({ item, now: args.now })
      day.sessionsCount++
      day.breakSeconds += presented.breakSeconds
      day.workedSeconds += presented.workedSeconds
    }
    const list = [...days.values()]
    return {
      month: args.month,
      timezone: args.timezone,
      workedSeconds: list.reduce((sum, day) => sum + day.workedSeconds, 0),
      days: list,
    }
  }
}
