<template>
  <article
    :id="`comment-${comment.id}`"
    class="flex items-start gap-2"
    :data-testid="comment.parentId === null ? 'comment' : 'comment-reply-item'"
    :data-comment-id="comment.id"
    :data-own="isOwn"
    :style="color ? { '--comment-author-color': color } : undefined"
  >
    <p
      v-if="comment.deleted"
      class="text-sm text-dimmed italic"
      data-testid="comment-deleted"
    >
      {{ t('comments.deleted') }}
    </p>

    <UAvatar
      v-if="!comment.deleted"
      :text="initial"
      :alt="authorName"
      size="sm"
      :ui="{
        root: ['shrink-0 mt-0.5', color ? 'bg-(--comment-author-color)' : 'bg-accented'],
        fallback: color ? 'text-white font-semibold' : 'text-muted font-semibold',
      }"
    />

    <div
      v-if="!comment.deleted"
      class="min-w-0 rounded-2xl px-3 py-2 ring-2 transition-shadow duration-700"
      :class="[
        'max-w-[85%]',
        isOwn ? 'bg-primary/10' : 'bg-elevated',
        highlighted ? 'ring-primary/50' : 'ring-transparent',
      ]"
      data-testid="comment-bubble"
    >
      <header class="flex items-start gap-2 min-w-0">
        <div class="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-2">
          <span
            class="text-sm font-medium truncate max-w-full"
            data-testid="comment-author"
          >{{ authorName }}</span>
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

      <CommentBody
        class="mt-1"
        :html="comment.body"
      />
      <CommentAttachments
        v-if="comment.files.length > 0"
        class="mt-2"
        :files="comment.files"
      />
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useUserStore } from '@/stores/user.store'
import { useCommentAuthor } from '@/composables/useCommentAuthor'
import { useCommentMenu } from '@/composables/useCommentMenu'
import CommentBody from './CommentBody.vue'
import CommentAttachments from './CommentAttachments.vue'

const props = defineProps<{
  comment: TvComment
  goalId: number
  highlighted: boolean
  canReply: boolean
}>()

const emit = defineEmits<{
  reply: []
}>()

const { t, locale } = useI18n()
const userStore = useUserStore()

const menu = useCommentMenu()
const menuButton = useTemplateRef('menuButton')
const menuOpen = computed(() => menu.open.value && menu.target.value?.comment.id === props.comment.id)

const { initial, color } = useCommentAuthor(computed(() => props.comment.author))
const isOwn = computed(() => props.comment.author?.id === userStore.payloadData?.id)
const authorName = computed(() => {
  if (isOwn.value) return t('comments.you')
  return props.comment.author?.name ?? t('comments.deletedUser')
})
const createdAt = computed(() =>
  new Date(props.comment.createdAt).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)

function showMenu() {
  const anchor = menuButton.value?.$el
  if (anchor instanceof HTMLElement) menu.show({ comment: props.comment, anchor })
}
</script>
