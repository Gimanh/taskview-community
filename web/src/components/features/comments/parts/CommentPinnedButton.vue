<template>
  <UPopover
    v-if="pinned.length > 0"
    v-model:open="open"
    :content="{ align: 'end' }"
    :ui="{ content: 'rounded-2xl' }"
  >
    <UButton
      :label="String(pinned.length)"
      icon="i-lucide-pin"
      color="neutral"
      variant="soft"
      size="xs"
      :aria-label="t('comments.pinnedTitle')"
      data-testid="comments-pinned"
    />

    <template #content>
      <div
        class="w-[min(22rem,calc(100vw-2rem))] p-3"
        data-testid="comments-pinned-list"
      >
        <h4 class="text-sm text-muted mb-2">
          {{ t('comments.pinnedTitle') }}
        </h4>
        <ul class="flex flex-col gap-2 max-h-[60vh] overflow-y-auto">
          <CommentPinnedEntry
            v-for="comment in pinned"
            :key="comment.id"
            :comment="comment"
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
import CommentPinnedEntry from './CommentPinnedEntry.vue'

const props = defineProps<{
  taskId: number
}>()

const emit = defineEmits<{
  show: [commentId: number]
}>()

const { t } = useI18n()
const commentsStore = useCommentsStore()

const open = ref(false)
const pinned = computed(() => commentsStore.pinnedOf(props.taskId))

function show(commentId: number) {
  open.value = false
  emit('show', commentId)
}
</script>
