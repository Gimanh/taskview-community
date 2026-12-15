<template>
  <div
    class="flex flex-col w-full"
    data-testid="search-task"
  >
    <ULink
      :to="taskRoute"
      class="flex items-center gap-2 w-full text-base text-start px-4 py-2"
    >
      <span class="min-w-0 flex-1">
        {{ task.description }}
        <span
          v-if="task.parent"
          class="block text-xs text-muted truncate"
          data-testid="search-task-parent"
        >
          {{ t('admin.searchSubtaskOf', { parent: task.parent.description }) }}
        </span>
      </span>
      <UBadge
        v-if="task.complete"
        color="neutral"
        variant="subtle"
        size="sm"
        :label="t('admin.searchCompleted')"
        data-testid="search-task-completed"
      />
    </ULink>
    <ULink
      v-for="decision in task.decisions"
      :key="decision.commentId"
      :to="{ ...taskRoute, query: { comment: decision.commentId } }"
      class="flex items-start gap-2 w-full text-sm text-start text-muted px-4 pb-2"
      data-testid="search-task-decision"
    >
      <UIcon
        :name="COMMENT_MARKS.decision.icon"
        class="size-4 shrink-0 mt-0.5 text-primary"
      />
      <span class="min-w-0 line-clamp-2">{{ decision.text }}</span>
    </ULink>
    <p
      v-if="hiddenDecisions > 0"
      class="text-xs text-dimmed px-4 pb-2"
    >
      {{ t('admin.searchMoreDecisions', { count: hiddenDecisions }) }}
    </p>
  </div>
</template>

<script lang="ts" setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ALL_TASKS_LIST_ID } from 'taskview-api'
import { COMMENT_MARKS } from '@/helpers/commentMarks'
import type { BaseScreenSearchTask } from '@/types/base-screen.types'

const props = defineProps<{ task: BaseScreenSearchTask }>()
const { t } = useI18n()

const taskRoute = computed(() => ({
  name: 'user',
  params: {
    projectId: props.task.goalId,
    listId: ALL_TASKS_LIST_ID,
    taskId: props.task.id,
  },
}))

const hiddenDecisions = computed(() => props.task.decisionsTotal - props.task.decisions.length)
</script>
