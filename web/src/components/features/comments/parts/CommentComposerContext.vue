<template>
  <div
    class="flex flex-col gap-1 px-3 py-1.5 border-b border-default text-xs min-w-0"
    data-testid="comment-context"
  >
    <div class="flex items-center gap-2 min-w-0">
      <UIcon
        :name="mode.type === 'edit' ? 'i-lucide-pencil' : 'i-lucide-reply'"
        class="size-3.5 shrink-0 text-primary"
      />
      <span class="font-medium shrink-0 max-w-1/2 truncate">{{ title }}</span>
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
    <p
      v-if="replyHint"
      class="flex items-start gap-1.5 text-dimmed"
      data-testid="comment-composer-reply-hint"
    >
      <UIcon
        :name="replyHint.posted ? 'i-lucide-send' : 'i-lucide-lock'"
        class="size-3.5 shrink-0 mt-px"
      />
      <span>{{ hintText }}</span>
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCommentAuthorName } from '@/composables/useCommentDisplayAuthor'
import type { CommentComposerReplyHint, CommentComposerTarget } from '@/types/comments.types'

const props = defineProps<{
  mode: CommentComposerTarget
  replyHint?: CommentComposerReplyHint | null
}>()

const emit = defineEmits<{
  cancel: []
}>()

const { t } = useI18n()
const { nameOf } = useCommentAuthorName()

const title = computed(() =>
  props.mode.type === 'edit' ? t('comments.editing') : t('comments.replyingTo', { name: nameOf(props.mode.comment) }),
)

const hintText = computed(() => {
  if (!props.replyHint) return ''
  const { provider, posted } = props.replyHint
  return posted ? t('comments.outbound.replyPosted', { provider }) : t('comments.external.replyLocal', { provider })
})

const snippet = computed(() => new DOMParser().parseFromString(props.mode.comment.body, 'text/html').body.textContent?.trim() ?? '')
</script>
