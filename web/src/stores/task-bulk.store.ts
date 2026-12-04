import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { TASK_BULK_MAX_TASKS, type TaskBulkOperation } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import { logError } from '@/helpers/Helper'
import type { TaskBulkSummary } from '@/types/task-bulk.types'
import { useTasksStore } from './tasks.store'

export const useTaskBulkStore = defineStore('taskBulk', () => {
  const tasksStore = useTasksStore()

  const active = ref(false)
  const running = ref(false)
  const selectedIds = ref<number[]>([])

  const selected = computed(() => new Set(selectedIds.value))
  const count = computed(() => selectedIds.value.length)

  // A selected task that is no longer in the list (another filter, deleted elsewhere) cannot be seen or unselected
  watch(
    () => tasksStore.tasks.length,
    () => {
      if (!selectedIds.value.length) return
      const loaded = new Set(tasksStore.tasks.map((task) => task.id))
      selectedIds.value = selectedIds.value.filter((id) => loaded.has(id))
    },
  )

  function start() {
    active.value = true
  }

  function stop() {
    active.value = false
    selectedIds.value = []
  }

  function toggle(taskId: number) {
    selectedIds.value = selected.value.has(taskId)
      ? selectedIds.value.filter((id) => id !== taskId)
      : [...selectedIds.value, taskId]
  }

  async function run(operation: TaskBulkOperation): Promise<TaskBulkSummary | null> {
    if (running.value || !selectedIds.value.length) return null
    running.value = true
    const summary: TaskBulkSummary = { updated: 0, deleted: 0, skipped: {} }
    const taskIds = [...selectedIds.value]

    for (let from = 0; from < taskIds.length; from += TASK_BULK_MAX_TASKS) {
      const chunk = taskIds.slice(from, from + TASK_BULK_MAX_TASKS)
      const result = await $tvApi.tasks.bulk({ taskIds: chunk, operation }).catch(logError)
      if (!result) {
        summary.skipped.failed = (summary.skipped.failed ?? 0) + chunk.length
        continue
      }
      tasksStore.applyBulkResult(result)
      summary.updated += result.updated.length
      summary.deleted += result.deleted.length
      for (const { reason } of result.skipped) summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1
    }

    running.value = false
    return summary
  }

  return { active, running, selectedIds, selected, count, start, stop, toggle, run }
})
