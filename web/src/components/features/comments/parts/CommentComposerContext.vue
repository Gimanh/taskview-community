<template>
  <div
    class="flex items-center gap-2 px-3 py-1.5 border-b border-default text-xs min-w-0"
    data-testid="comment-context"
  >
    <UIcon
      :name="mode.type === 'edit' ? 'i-lucide-pencil' : 'i-lucide-reply'"
      class="size-3.5 shrink-0 text-primary"
    />
    <span class="font-medium shrink-0">{{ title }}</span>
    <span class="text-dimmed truncate flex-1">{{ snippet }}</span>
    <UButton
      icon="i-lucide-x"
      color="neutral"
      variant="soft"
      size="xs"
      :aria-label="t('common.cancel')"
      data-testid="comment-context-cancel"
      @click="emit('cancel')"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useUserStore } from '@/stores/user.store'
import type { CommentComposerTarget } from '@/types/comments.types'

const props = defineProps<{
  mode: CommentComposerTarget
}>()

const emit = defineEmits<{
  cancel: []
}>()

const { t } = useI18n()
const userStore = useUserStore()

const title = computed(() => {
  if (props.mode.type === 'edit') return t('comments.editing')
  const author = props.mode.comment.author
  const name = author?.id === userStore.payloadData?.id ? t('comments.you') : (author?.name ?? t('comments.deletedUser'))
  return t('comments.replyingTo', { name })
})

const snippet = computed(() => new DOMParser().parseFromString(props.mode.comment.body, 'text/html').body.textContent?.trim() ?? '')
</script>
