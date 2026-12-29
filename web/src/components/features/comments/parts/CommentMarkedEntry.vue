<template>
  <li
    class="flex flex-col gap-1.5 rounded-xl bg-elevated px-3 py-2"
    :data-testid="`comment-${view.testId}-entry`"
  >
    <div class="flex flex-wrap items-baseline gap-x-2 min-w-0">
      <UIcon
        v-if="comment.external"
        :name="INTEGRATION_PROVIDERS[comment.external.provider].icon"
        class="size-3.5 shrink-0 self-center text-muted"
        :aria-label="INTEGRATION_PROVIDERS[comment.external.provider].label"
        data-testid="comment-marked-provider"
      />
      <span
        class="text-sm font-medium truncate max-w-full"
        :title="comment.external ? authorName : undefined"
      >{{ authorName }}</span>
      <time
        class="text-xs text-dimmed"
        :datetime="comment.createdAt"
      >{{ createdAt }}</time>
    </div>
    <p class="text-sm text-muted line-clamp-3 break-words">
      {{ text || t('comments.pinnedFilesOnly', { count: comment.files.length }) }}
    </p>
    <div class="flex flex-wrap items-center gap-1.5">
      <UButton
        :label="t('comments.showInThread')"
        icon="i-lucide-corner-down-right"
        color="primary"
        variant="soft"
        size="xs"
        :data-testid="`comment-${view.testId}-show`"
        @click="emit('show')"
      />
      <UButton
        v-if="canAddTask"
        :label="t('comments.createTask')"
        :loading="busy"
        icon="i-lucide-list-plus"
        color="neutral"
        variant="soft"
        size="xs"
        :data-testid="`comment-${view.testId}-create-task`"
        @click="createTask(comment)"
      />
      <UButton
        v-if="canAddComments"
        :label="t(view.unmarkKey)"
        :disabled="busy"
        :icon="view.offIcon"
        color="neutral"
        variant="soft"
        size="xs"
        :data-testid="`comment-${view.testId}-unmark`"
        @click="setMark({ comment, mark, marked: false })"
      />
    </div>
  </li>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { useCommentActions } from '@/composables/useCommentActions'
import { useCommentAuthorName } from '@/composables/useCommentDisplayAuthor'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import { commentPlainText } from '@/helpers/commentText'
import { COMMENT_MARKS } from '@/helpers/commentMarks'
import type { CommentMark } from '@/types/comments.types'

const props = defineProps<{
  comment: TvComment
  mark: CommentMark
}>()

const emit = defineEmits<{
  show: []
}>()

const { t, locale } = useI18n()
const { nameOf } = useCommentAuthorName()
const { canAddComments, canAddTask } = useGoalPermissions()
const { busy, setMark, createTask } = useCommentActions()

const view = computed(() => COMMENT_MARKS[props.mark])

const authorName = computed(() => nameOf(props.comment))
const createdAt = computed(() =>
  new Date(props.comment.createdAt).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)
const text = computed(() => commentPlainText(props.comment.body))
</script>
