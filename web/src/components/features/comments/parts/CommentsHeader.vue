<template>
  <div class="flex items-center gap-2 mb-3">
    <h3 class="text-sm text-muted flex-1 min-w-0 truncate whitespace-nowrap">
      {{ t('comments.title') }}
      <span
        v-if="total > 0"
        class="text-dimmed"
        data-testid="comments-count"
      >· {{ total }}</span>
    </h3>
    <CommentsExternalSyncButton
      v-if="external?.canSync"
      :task-id="taskId"
      :external="external"
    />
    <CommentMarkedButton
      v-for="mark in COMMENT_MARK_ORDER"
      :key="mark"
      :task-id="taskId"
      :mark="mark"
      @show="emit('show', $event)"
    />
    <CommentFollowButton
      :task-id="taskId"
      :compact="!!external?.canSync"
    />
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { TvTaskCommentsExternal } from 'taskview-api'
import { COMMENT_MARK_ORDER } from '@/helpers/commentMarks'
import CommentFollowButton from './CommentFollowButton.vue'
import CommentMarkedButton from './CommentMarkedButton.vue'
import CommentsExternalSyncButton from './CommentsExternalSyncButton.vue'

defineProps<{
  taskId: number
  total: number
  external: TvTaskCommentsExternal | null
}>()

const emit = defineEmits<{
  show: [commentId: number]
}>()

const { t } = useI18n()
</script>
