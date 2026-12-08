import type { TaskBulkOperation, TaskBulkSkipReason } from 'taskview-api'

export type TaskBulkSummary = {
  updated: number
  deleted: number
  skipped: Partial<Record<TaskBulkSkipReason, number>>
}

export type TaskBulkApply = (operation: TaskBulkOperation) => Promise<void>

export type TaskBulkMenuItem = {
  label: string
  icon?: string
  onSelect?: () => void
  children?: TaskBulkMenuItem[]
}

export type TaskBulkMenu = {
  key: string
  label: string
  icon: string
  items: TaskBulkMenuItem[]
}

export type TaskBulkDeadlineValue = {
  endDate: string | null
  endTime: string | null
}
