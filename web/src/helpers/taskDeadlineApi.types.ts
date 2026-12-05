import type { CalendarDate, Time } from '@internationalized/date'

export type TaskDeadlineLocalValue = {
  date: CalendarDate
  time?: Time
}

export type TaskDeadlineApiValue = {
  date: string
  time: string | null
}
