<template>
  <div
    class="flex flex-col"
    data-testid="comment-thread"
  >
    <CommentItem
      :comment="comment"
      :goal-id="goalId"
      :highlighted="highlightedId === comment.id"
      :can-reply="canAddComments && !comment.deleted"
      @reply="emit('reply', comment)"
    />

    <div
      v-if="comment.replies.length > 0"
      class="ml-[13px] flex flex-col"
      data-testid="comment-replies"
    >
      <div
        v-for="(reply, index) in comment.replies"
        :key="reply.id"
        class="relative flex pt-3"
      >
        <span
          v-if="index < comment.replies.length - 1"
          class="absolute left-0 inset-y-0 border-l-2 border-primary/50"
        />
        <span
          class="w-4 mr-2 shrink-0"
          :class="index === comment.replies.length - 1 ? '-mt-3 h-[30px] rounded-bl-xl border-b-2 border-l-2 border-primary/50' : ''"
        />
        <CommentItem
          :comment="reply"
          :goal-id="goalId"
          :highlighted="highlightedId === reply.id"
          :can-reply="false"
          class="flex-1 min-w-0"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { TvComment } from 'taskview-api'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import CommentItem from './CommentItem.vue'

defineProps<{
  comment: TvComment
  goalId: number
  highlightedId: number | null
}>()

const emit = defineEmits<{
  reply: [comment: TvComment]
}>()

const { canAddComments } = useGoalPermissions()
</script>
