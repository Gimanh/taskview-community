import { DateTime } from 'luxon'
import type { WorkTimeMonthRange, WorkTimeMonthRangeArgs, WorkTimeZonedArgs } from './types'

export class WorkTimeCalendar {
  static monthRange(args: WorkTimeMonthRangeArgs): WorkTimeMonthRange {
    const start = DateTime.fromFormat(args.month, 'yyyy-MM', { zone: args.timezone }).startOf('month')
    return { from: start.toJSDate(), to: start.plus({ months: 1 }).toJSDate() }
  }

  static monthDays(args: WorkTimeMonthRangeArgs): string[] {
    const start = DateTime.fromFormat(args.month, 'yyyy-MM', { zone: args.timezone }).startOf('month')
    return Array.from({ length: start.daysInMonth ?? 0 }, (_, index) => start.plus({ days: index }).toFormat('yyyy-MM-dd'))
  }

  static day(args: WorkTimeZonedArgs): string {
    return DateTime.fromJSDate(args.date, { zone: args.timezone }).toFormat('yyyy-MM-dd')
  }

  static time(args: WorkTimeZonedArgs): string {
    return DateTime.fromJSDate(args.date, { zone: args.timezone }).toFormat('HH:mm')
  }
}
