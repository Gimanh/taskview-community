import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useKanbanStore } from '@/stores/kanban.store'
import { useGoalListsStore } from '@/stores/goal-lists.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { useUserOptions } from '@/composables/useUserOptions'
import { DEFAULT_ID } from '@/types/app.types'
import type { TaskBulkApply, TaskBulkMenu } from '@/types/task-bulk.types'

export function useTaskBulkMenus(apply: TaskBulkApply) {
  const { t } = useI18n()
  const kanbanStore = useKanbanStore()
  const goalListsStore = useGoalListsStore()
  const { options: userOptions } = useUserOptions()
  const {
    canEditTaskPriority,
    canEditTaskStatus,
    canManageKanban,
    canViewKanban,
    canViewTasks,
    canAssignUsersToTask,
  } = useGoalPermissions()

  const priority = computed<TaskBulkMenu>(() => ({
    key: 'priority',
    label: t('tasks.bulk.priority'),
    icon: 'i-lucide-signal',
    items: [
      { label: t('tasks.priorityHigh'), onSelect: () => apply({ type: 'priority', priorityId: 3 }) },
      { label: t('tasks.priorityMedium'), onSelect: () => apply({ type: 'priority', priorityId: 2 }) },
      { label: t('tasks.priorityLow'), onSelect: () => apply({ type: 'priority', priorityId: 1 }) },
      { label: t('tasks.priorityNone'), onSelect: () => apply({ type: 'priority', priorityId: null }) },
    ],
  }))

  const completion = computed<TaskBulkMenu>(() => ({
    key: 'complete',
    label: t('tasks.bulk.completion'),
    icon: 'i-lucide-circle-check',
    items: [
      { label: t('tasks.bulk.markDone'), icon: 'i-lucide-check', onSelect: () => apply({ type: 'complete', complete: true }) },
      { label: t('tasks.bulk.markNotDone'), icon: 'i-lucide-undo-2', onSelect: () => apply({ type: 'complete', complete: false }) },
    ],
  }))

  const column = computed<TaskBulkMenu>(() => ({
    key: 'status',
    label: t('tasks.bulk.column'),
    icon: 'i-lucide-kanban',
    items: kanbanStore.statuses.map((status) => ({
      label: status.name.startsWith('msg.') ? t(status.name) : status.name,
      onSelect: () => apply({ type: 'status', statusId: status.id === DEFAULT_ID ? null : status.id }),
    })),
  }))

  const list = computed<TaskBulkMenu>(() => ({
    key: 'list',
    label: t('tasks.bulk.list'),
    icon: 'i-lucide-list',
    items: [
      { label: t('tasks.noList'), onSelect: () => apply({ type: 'list', goalListId: null }) },
      ...goalListsStore.lists.map((item) => ({
        label: item.name,
        onSelect: () => apply({ type: 'list', goalListId: item.id }),
      })),
    ],
  }))

  const assignees = computed<TaskBulkMenu>(() => ({
    key: 'assignees',
    label: t('tasks.bulk.assignees'),
    icon: 'i-lucide-users',
    items: [
      {
        label: t('tasks.bulk.assign'),
        icon: 'i-lucide-user-plus',
        children: userOptions.value.map((user) => ({
          label: user.label,
          onSelect: () => apply({ type: 'assignees', mode: 'add', userIds: [user.value] }),
        })),
      },
      {
        label: t('tasks.bulk.unassign'),
        icon: 'i-lucide-user-minus',
        children: userOptions.value.map((user) => ({
          label: user.label,
          onSelect: () => apply({ type: 'assignees', mode: 'remove', userIds: [user.value] }),
        })),
      },
    ],
  }))

  return computed<TaskBulkMenu[]>(() => [
    ...(canEditTaskPriority.value ? [priority.value] : []),
    ...(canEditTaskStatus.value ? [completion.value] : []),
    ...(canViewKanban.value && canManageKanban.value && kanbanStore.statuses.length ? [column.value] : []),
    ...(canViewTasks.value ? [list.value] : []),
    ...(canAssignUsersToTask.value && userOptions.value.length ? [assignees.value] : []),
  ])
}
