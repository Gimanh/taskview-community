import {
  WORK_TIME_FUTURE_TOLERANCE_MS,
  WORK_TIME_MAX_RANGE_MS,
  WORK_TIME_MAX_SESSION_MS,
  type WorkTimeBreakCheckArgs,
  type WorkTimeBreakRange,
  type WorkTimeRangeCheckArgs,
  type WorkTimeRangeLimitArgs,
  type WorkTimeStartCheckArgs,
} from './types'

export class WorkTimeRules {
  static sessionRangeError(args: WorkTimeRangeCheckArgs): string | null {
    const start = args.startedAt.getTime()
    const end = args.endedAt.getTime()
    if (end <= start) return 'endedAt must be later than startedAt'
    if (end > args.now.getTime() + WORK_TIME_FUTURE_TOLERANCE_MS) return 'a session cannot end in the future'
    if (end - start > WORK_TIME_MAX_SESSION_MS) return 'a session cannot be longer than 24 hours'
    return null
  }

  static startError(args: WorkTimeStartCheckArgs): string | null {
    return args.startedAt.getTime() > args.now.getTime() + WORK_TIME_FUTURE_TOLERANCE_MS
      ? 'a session cannot start in the future'
      : null
  }

  static breaksError(args: WorkTimeBreakCheckArgs): string | null {
    const sorted = WorkTimeRules.sortBreaks(args.breaks)
    let previousEnd = args.startedAt.getTime()
    for (const item of sorted) {
      const start = item.startedAt.getTime()
      const end = item.endedAt.getTime()
      if (end <= start) return 'a break must end after it starts'
      if (start < args.startedAt.getTime() || end > args.endedAt.getTime()) return 'breaks must lie inside the session'
      if (start < previousEnd) return 'breaks must not overlap'
      previousEnd = end
    }
    return null
  }

  static rangeError(args: WorkTimeRangeLimitArgs): string | null {
    const span = args.to.getTime() - args.from.getTime()
    if (span <= 0) return 'to must be later than from'
    if (span > WORK_TIME_MAX_RANGE_MS) return 'the range cannot be wider than 62 days'
    return null
  }

  static sortBreaks(breaks: WorkTimeBreakRange[]): WorkTimeBreakRange[] {
    return [...breaks].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
  }
}
