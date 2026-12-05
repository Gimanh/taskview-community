<template>
  <section
    v-if="canViewComments"
    class="w-full rounded-2xl bg-accented/20 p-3.5 @container"
    data-testid="task-comments"
  >
    <div class="flex items-center gap-2 mb-3">
      <h3 class="text-sm text-muted flex-1">
        {{ t('comments.title') }}
        <span
          v-if="total > 0"
          class="text-dimmed"
          data-testid="comments-count"
        >· {{ total }}</span>
      </h3>
      <CommentMarkedButton
        v-for="mark in COMMENT_MARK_ORDER"
        :key="mark"
        :task-id="taskId"
        :mark="mark"
        @show="showMarked"
      />
      <CommentFollowButton :task-id="taskId" />
    </div>

    <CommentsLoadState
      v-if="!thread?.loaded"
      :failed="failed"
      @retry="load(taskId)"
    />

    <p
      v-else-if="items.length === 0"
      class="text-sm text-dimmed"
      data-testid="comments-empty"
    >
      {{ canAddComments ? t('comments.emptyHint') : t('comments.empty') }}
    </p>

    <div
      v-else
      class="relative"
    >
      <div
        ref="scroller"
        class="flex flex-col gap-4 max-h-[28rem] overflow-y-auto -mr-2 pr-2"
        data-testid="comments-scroller"
      >
        <UButton
          v-if="hasOlder"
          :label="t('comments.loadOlder')"
          :loading="thread?.loading"
          icon="i-lucide-chevrons-up"
          color="neutral"
          variant="soft"
          size="xs"
          class="self-start shrink-0"
          data-testid="comments-load-older"
          @click="loadOlder"
        />
        <CommentThread
          v-for="comment in items"
          :key="comment.id"
          :comment="comment"
          :goal-id="goalId"
          :highlighted-id="target?.comment.id ?? highlightedId"
          @reply="replyTo"
        />
        <UIcon
          v-if="thread?.loadingNewer"
          name="i-lucide-loader-2"
          class="size-4 shrink-0 self-center animate-spin text-muted"
        />
      </div>

      <CommentsJumpToLatest
        v-if="hasNewer || !atBottom"
        @click="toLatest"
      />
    </div>

    <CommentThreadMenu @edit="edit" />

    <CommentEditor
      v-if="canAddComments"
      ref="composer"
      :key="editorKey"
      class="mt-4 max-lg:-mx-[13px] max-lg:-mb-[13px] max-lg:rounded-[15px]"
      :task-id="taskId"
      :goal-id="goalId"
      :initial-body="target?.type === 'edit' ? target.comment.body : undefined"
      :initial-files="target?.type === 'edit' ? target.comment.files : undefined"
      :placeholder="placeholder"
      :submit-label="submitLabel"
      :submit="send"
      :cancellable="target !== null"
      data-testid="comment-new"
      @cancel="reset"
    >
      <template
        v-if="target"
        #context
      >
        <CommentComposerContext
          :mode="target"
          @cancel="reset"
        />
      </template>
    </CommentEditor>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCommentsStore } from '@/stores/comments.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { useCommentFocus } from '@/composables/useCommentFocus'
import { useCommentComposer } from '@/composables/useCommentComposer'
import { useCommentScroll } from '@/composables/useCommentScroll'
import { useCommentThread } from '@/composables/useCommentThread'
import { provideCommentMenu } from '@/composables/useCommentMenu'
import { COMMENT_MARK_ORDER } from '@/helpers/commentMarks'
import CommentThread from './parts/CommentThread.vue'
import CommentThreadMenu from './parts/CommentThreadMenu.vue'
import CommentsLoadState from './parts/CommentsLoadState.vue'
import CommentsJumpToLatest from './parts/CommentsJumpToLatest.vue'
import CommentEditor from './parts/CommentEditor.vue'
import CommentFollowButton from './parts/CommentFollowButton.vue'
import CommentMarkedButton from './parts/CommentMarkedButton.vue'
import CommentComposerContext from './parts/CommentComposerContext.vue'

const props = defineProps<{
  taskId: number
  goalId: number
}>()

const { t } = useI18n()
const toast = useToast()
const commentsStore = useCommentsStore()
const { canViewComments, canAddComments } = useGoalPermissions()

const failed = ref(false)
provideCommentMenu()
const { thread, items, hasOlder, hasNewer, total, newestId } = useCommentThread(() => props.taskId)
const { highlightedId, focus } = useCommentFocus({ taskId: () => props.taskId, thread })
const composer = useTemplateRef('composer')
const { target, submitLabel, placeholder, editorKey, replyTo, edit, reset, send } = useCommentComposer({
  taskId: () => props.taskId,
  focus: () => composer.value?.focus(),
  onPosted: async (comment) => {
    await nextTick()
    if (comment.parentId === null) showNewest()
    else void focus(comment.id)
  },
})
const scroller = useTemplateRef<HTMLElement>('scroller')
const { atBottom, loadOlder, toBottom: showNewest, toLatest } = useCommentScroll({
  scroller,
  newestId,
  hasNewer,
  loadOlder: () => commentsStore.loadOlder(props.taskId),
  loadNewer: () => commentsStore.loadNewer(props.taskId),
  loadLatest: () => commentsStore.fetchThread(props.taskId),
})

watch(
  () => [props.taskId, canViewComments.value] as const,
  async ([taskId, allowed], previous) => {
    if (previous && previous[0] !== taskId) commentsStore.forget(previous[0])
    reset()
    if (allowed) await load(taskId)
  },
  { immediate: true },
)

watch(
  () => [props.taskId, canAddComments.value] as const,
  ([taskId, allowed]) => {
    if (allowed) void commentsStore.fetchMentionable(taskId)
  },
  { immediate: true },
)

onBeforeUnmount(() => commentsStore.forget(props.taskId))

async function showMarked(commentId: number) {
  if (await focus(commentId)) return
  toast.add({ title: t('comments.errors.showFailed'), color: 'error' })
  void commentsStore.fetchMarks(props.taskId)
}

async function load(taskId: number) {
  failed.value = false
  void commentsStore.fetchConfig()
  void commentsStore.fetchTaskState(taskId)
  void commentsStore.fetchMarks(taskId)
  failed.value = !(await commentsStore.fetchThread(taskId))
}
</script>
