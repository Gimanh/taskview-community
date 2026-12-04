import type { TaskDeadlineApiValue, TaskDeadlineLocalValue } from './taskDeadlineApi.types'

/**
 * A date picked in the local timezone, as the API stores it: with a time it is converted to UTC,
 * without one the calendar day is sent as is.
 */
export function toApiDateTime({ date, time }: TaskDeadlineLocalValue): TaskDeadlineApiValue {
  if (!time) return { date: date.toString(), time: null }
  const local = new Date(date.year, date.month - 1, date.day, time.hour, time.minute, 0)
  const y = local.getUTCFullYear()
  const m = String(local.getUTCMonth() + 1).padStart(2, '0')
  const d = String(local.getUTCDate()).padStart(2, '0')
  const h = String(local.getUTCHours()).padStart(2, '0')
  const min = String(local.getUTCMinutes()).padStart(2, '0')
  return { date: `${y}-${m}-${d}`, time: `${h}:${min}:00` }
}
