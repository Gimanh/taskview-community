import type { WorkTimeDayRange, WorkTimeInstantArgs, WorkTimeShiftMonthArgs } from '@/components/features/work-time/workTime.types'

const pad = (value: number) => String(value).padStart(2, '0')

export function workTimeTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function workTimeDayOf(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function workTimeToday(): string {
  return workTimeDayOf(new Date())
}

export function workTimeMonthOf(day: string): string {
  return day.slice(0, 7)
}

export function workTimeParseDay(day: string): Date {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date)
}

export function workTimeDayRange(day: string): WorkTimeDayRange {
  const start = workTimeParseDay(day)
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
  return { from: start.toISOString(), to: end.toISOString() }
}

export function workTimeShiftMonth(args: WorkTimeShiftMonthArgs): string {
  const [year, value] = args.month.split('-').map(Number)
  const shifted = new Date(year, value - 1 + args.delta, 1)
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}`
}

export function workTimeClock(iso: string): string {
  const date = new Date(iso)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function workTimeHours(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60))
  return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
}

// A time earlier than the reference belongs to the next day: a shift that runs past midnight
export function workTimeInstant(args: WorkTimeInstantArgs): Date {
  const [hours, minutes] = args.time.split(':').map(Number)
  const base = workTimeParseDay(args.day)
  const instant = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hours, minutes)
  if (args.after && instant.getTime() <= args.after.getTime()) instant.setDate(instant.getDate() + 1)
  return instant
}
