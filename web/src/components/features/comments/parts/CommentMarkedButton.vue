<template>
  <UPopover
    v-if="comments.length > 0"
    v-model:open="open"
    :content="{ align: 'end' }"
    :ui="{ content: 'rounded-2xl' }"
  >
    <UButton
      :label="String(comments.length)"
      :icon="view.icon"
      color="neutral"
      variant="soft"
      size="xs"
      :aria-label="t(view.titleKey)"
      :data-testid="`comments-${view.testId}`"
    />

    <template #content>
      <div
        class="w-[min(22rem,calc(100vw-2rem))] p-3"
        :data-testid="`comments-${view.testId}-list`"
      >
        <h4 class="text-sm text-muted mb-2">
          {{ t(view.titleKey) }}
        </h4>
        <ul class="flex flex-col gap-2 max-h-[60vh] overflow-y-auto">
          <CommentMarkedEntry
            v-for="comment in comments"
            :key="comment.id"
            :comment="comment"
            :mark="mark"
            @show="show(comment.id)"
          />
        </ul>
      </div>
    </template>
  </UPopover>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCommentsStore } from '@/stores/comments.store'
import { COMMENT_MARKS } from '@/helpers/commentMarks'
import type { CommentMark } from '@/types/comments.types'
import CommentMarkedEntry from './CommentMarkedEntry.vue'

const props = defineProps<{
  taskId: number
  mark: CommentMark
}>()

const emit = defineEmits<{
  show: [commentId: number]
}>()

const { t } = useI18n()
const commentsStore = useCommentsStore()

const open = ref(false)
const view = computed(() => COMMENT_MARKS[props.mark])
const comments = computed(() =>
  props.mark === 'pinned' ? commentsStore.pinnedOf(props.taskId) : commentsStore.decisionsOf(props.taskId),
)

function show(commentId: number) {
  open.value = false
  emit('show', commentId)
}
</script>
