<template>
  <header class="flex items-start gap-2 min-w-0">
    <div class="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span
        class="text-sm font-medium truncate max-w-full"
        :title="comment.external ? authorName : undefined"
        :data-testid="comment.external ? 'comment-author-login' : 'comment-author'"
      >{{ authorName }}</span>
      <CommentExternalBadge
        v-if="comment.external"
        :external="comment.external"
      />
      <span class="text-xs text-dimmed">
        <time :datetime="comment.createdAt">{{ createdAt }}</time>
        <span
          v-if="comment.editedAt"
          data-testid="comment-edited"
        > · {{ t('comments.edited') }}</span>
      </span>
      <UIcon
        v-if="comment.pinnedAt"
        name="i-lucide-pin"
        class="size-3.5 self-center text-primary"
        :aria-label="t('comments.pinned')"
        data-testid="comment-pinned-mark"
      />
      <UBadge
        v-if="comment.decidedAt"
        :label="t('comments.decision')"
        icon="i-lucide-badge-check"
        color="primary"
        variant="soft"
        size="sm"
        class="self-center"
        data-testid="comment-decision-mark"
      />
    </div>
    <UButton
      v-if="canReply"
      icon="i-lucide-reply"
      color="neutral"
      variant="soft"
      size="xs"
      class="shrink-0"
      :aria-label="t('comments.reply')"
      data-testid="comment-reply"
      @click="emit('reply')"
    >
      <span class="hidden @md:inline">{{ t('comments.reply') }}</span>
    </UButton>
    <UButton
      v-if="menu.hasActions(comment)"
      ref="menuButton"
      icon="i-lucide-ellipsis"
      color="neutral"
      variant="soft"
      size="xs"
      class="shrink-0"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      :aria-label="t('comments.actions')"
      data-testid="comment-menu"
      @click="showMenu"
    />
  </header>
</template>

<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useCommentMenu } from '@/composables/useCommentMenu'
import CommentExternalBadge from './CommentExternalBadge.vue'

const props = defineProps<{
  comment: TvComment
  authorName: string
  canReply: boolean
}>()

const emit = defineEmits<{
  reply: []
}>()

const { t, locale } = useI18n()

const menu = useCommentMenu()
const menuButton = useTemplateRef('menuButton')
const menuOpen = computed(() => menu.open.value && menu.target.value?.comment.id === props.comment.id)

const createdAt = computed(() =>
  new Date(props.comment.createdAt).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)

function showMenu() {
  const anchor = menuButton.value?.$el
  if (anchor instanceof HTMLElement) menu.show({ comment: props.comment, anchor })
}
</script>
