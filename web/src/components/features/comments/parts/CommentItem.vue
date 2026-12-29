<template>
  <article
    :id="`comment-${comment.id}`"
    class="flex items-start gap-2"
    :data-testid="comment.parentId === null ? 'comment' : 'comment-reply-item'"
    :data-comment-id="comment.id"
    :data-own="own"
    :style="color ? { '--comment-author-color': color } : undefined"
  >
    <p
      v-if="comment.deleted"
      class="text-sm text-dimmed italic"
      data-testid="comment-deleted"
    >
      {{ deletedText }}
    </p>

    <UAvatar
      v-if="!comment.deleted"
      :src="avatarUrl"
      referrerpolicy="no-referrer"
      :text="initial"
      :alt="name"
      size="sm"
      :ui="{
        root: ['shrink-0 mt-0.5', color ? 'bg-(--comment-author-color)' : 'bg-accented'],
        fallback: color ? 'text-white font-semibold' : 'text-muted font-semibold',
      }"
      data-testid="comment-avatar"
    />

    <div
      v-if="!comment.deleted"
      class="min-w-0 rounded-2xl px-3 py-2 ring-2 transition-shadow duration-700"
      :class="[
        'max-w-[85%]',
        own ? 'bg-primary/10' : 'bg-elevated',
        highlighted ? 'ring-primary/50' : 'ring-transparent',
      ]"
      data-testid="comment-bubble"
    >
      <CommentItemHeader
        :comment="comment"
        :author-name="name"
        :can-reply="canReply"
        @reply="emit('reply')"
      />

      <CommentBody
        class="mt-1"
        :html="comment.body"
        :continued-url="comment.external?.truncated ? comment.external.url : null"
        :provider="providerLabel"
      />
      <CommentAttachments
        v-if="comment.files.length > 0"
        class="mt-2"
        :files="comment.files"
      />
      <CommentOutboundStatus
        v-if="comment.outbound"
        class="mt-1.5"
        :comment="comment"
        :outbound="comment.outbound"
        :own="own"
      />
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useCommentDisplayAuthor } from '@/composables/useCommentDisplayAuthor'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import CommentItemHeader from './CommentItemHeader.vue'
import CommentBody from './CommentBody.vue'
import CommentAttachments from './CommentAttachments.vue'
import CommentOutboundStatus from './CommentOutboundStatus.vue'

const props = defineProps<{
  comment: TvComment
  goalId: number
  highlighted: boolean
  canReply: boolean
}>()

const emit = defineEmits<{
  reply: []
}>()

const { t } = useI18n()

const { own, name, initial, color, avatarUrl } = useCommentDisplayAuthor(() => props.comment)

const providerLabel = computed(() => (props.comment.external ? INTEGRATION_PROVIDERS[props.comment.external.provider].label : undefined))
const deletedText = computed(() =>
  providerLabel.value ? t('comments.external.deleted', { provider: providerLabel.value }) : t('comments.deleted'),
)
</script>
