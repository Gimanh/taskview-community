<template>
  <div
    class="flex flex-wrap items-center gap-2 p-2 bg-tv-ui-bg-elevated rounded-3xl"
    data-testid="task-bulk-bar"
  >
    <UBadge
      :label="t('tasks.bulk.selected', { count: bulk.count })"
      icon="i-lucide-list-checks"
      color="primary"
      variant="subtle"
      size="lg"
      data-testid="task-bulk-count"
    />

    <p
      v-if="!bulk.count"
      class="text-sm text-muted"
    >
      {{ t('tasks.bulk.hint') }}
    </p>

    <template v-else>
      <TaskBulkDeadlinePopover
        v-if="canEditTaskDeadline"
        :disabled="bulk.running"
        @apply="apply({ type: 'deadline', ...$event })"
      />

      <UDropdownMenu
        v-for="menu in menus"
        :key="menu.key"
        :items="menu.items"
      >
        <UButton
          :icon="menu.icon"
          :label="menu.label"
          trailing-icon="i-lucide-chevron-down"
          color="neutral"
          variant="soft"
          size="sm"
          :disabled="bulk.running"
          :data-testid="`task-bulk-${menu.key}`"
        />
      </UDropdownMenu>

      <UButton
        v-if="canDeleteTask"
        icon="i-lucide-trash-2"
        :label="t('common.delete')"
        color="error"
        variant="soft"
        size="sm"
        :disabled="bulk.running"
        data-testid="task-bulk-delete"
        @click="deleteOpen = true"
      />
    </template>

    <UButton
      icon="i-lucide-x"
      :label="t('tasks.bulk.exit')"
      color="neutral"
      variant="soft"
      size="sm"
      class="ms-auto"
      :loading="bulk.running"
      data-testid="task-bulk-exit"
      @click="bulk.stop()"
    />

    <TaskBulkDeleteDialog
      v-model:open="deleteOpen"
      :count="bulk.count"
      @confirm="apply({ type: 'delete' })"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TaskBulkOperation, TaskBulkSkipReason } from 'taskview-api'
import { useTaskBulkStore } from '@/stores/task-bulk.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { useTaskBulkMenus } from '@/composables/useTaskBulkMenus'
import TaskBulkDeadlinePopover from './TaskBulkDeadlinePopover.vue'
import TaskBulkDeleteDialog from './TaskBulkDeleteDialog.vue'

const SKIP_REASON_KEYS: Record<TaskBulkSkipReason, string> = {
  forbidden: 'tasks.bulk.skippedForbidden',
  invalid: 'tasks.bulk.skippedInvalid',
  not_found: 'tasks.bulk.skippedNotFound',
  failed: 'tasks.bulk.skippedFailed',
}

const { t } = useI18n()
const toast = useToast()
const bulk = useTaskBulkStore()
const { canEditTaskDeadline, canDeleteTask } = useGoalPermissions()

const deleteOpen = ref(false)
const menus = useTaskBulkMenus(apply)

async function apply(operation: TaskBulkOperation) {
  const summary = await bulk.run(operation)
  if (!summary) return

  const skipped = (Object.keys(summary.skipped) as TaskBulkSkipReason[])
    .map((reason) => t(SKIP_REASON_KEYS[reason], { count: summary.skipped[reason] }))
  const done = summary.deleted
    ? t('tasks.bulk.resultDeleted', { count: summary.deleted })
    : t('tasks.bulk.resultUpdated', { count: summary.updated })

  toast.add({
    title: done,
    description: skipped.length ? `${t('tasks.bulk.resultSkipped')}: ${skipped.join(', ')}` : undefined,
    color: skipped.length ? 'warning' : 'success',
  })
}
</script>
