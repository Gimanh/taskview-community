import type { TaskItem } from '@/types/tasks.types'

/** Days as YYYY-MM-DD, both inclusive */
export type MainCalendarPeriod = {
  from: string
  to: string
}

export type MainCalendarFetchArgs = {
  period: MainCalendarPeriod
  /** Tasks of every organization of the user instead of the open one */
  allOrganizations: boolean
}

export type MainCalendarState = {
  tasks: TaskItem[]
  loading: boolean
  period: MainCalendarPeriod | null
  allOrganizations: boolean
}
