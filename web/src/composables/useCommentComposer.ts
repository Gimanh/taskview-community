import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useCommentsStore } from '@/stores/comments.store'
import type { CommentComposerTarget, CommentDraft, UseCommentComposerArgs } from '@/types/comments.types'

export function useCommentComposer(args: UseCommentComposerArgs) {
  const { t } = useI18n()
  const toast = useToast()
  const commentsStore = useCommentsStore()

  const target = ref<CommentComposerTarget | null>(null)

  const submitLabel = computed(() => {
    if (target.value?.type === 'edit') return t('common.save')
    return target.value?.type === 'reply' ? t('comments.reply') : t('comments.send')
  })
  const placeholder = computed(() => (target.value?.type === 'reply' ? t('comments.replyPlaceholder') : t('comments.placeholder')))
  const editorKey = computed(() => (target.value?.type === 'edit' ? `edit-${target.value.comment.id}` : 'compose'))

  async function aim(next: CommentComposerTarget) {
    target.value = next
    await nextTick()
    args.focus()
  }

  const replyTo = (comment: TvComment) => aim({ type: 'reply', comment })
  const edit = (comment: TvComment) => aim({ type: 'edit', comment })
  const reset = () => (target.value = null)

  async function send(draft: CommentDraft): Promise<boolean> {
    const current = target.value
    const outcome =
      current?.type === 'edit'
        ? await commentsStore.update({ commentId: current.comment.id, body: draft.body, fileIds: draft.fileIds })
        : await commentsStore.create({
          taskId: args.taskId(),
          parentId: current?.type === 'reply' ? current.comment.id : null,
          body: draft.body,
          fileIds: draft.fileIds,
        })
    if (outcome.errorKey) toast.add({ title: t(outcome.errorKey), color: 'error' })
    if (outcome.comment) reset()
    if (outcome.comment && current?.type !== 'edit') args.onPosted(outcome.comment)
    return outcome.comment !== null
  }

  return { target, submitLabel, placeholder, editorKey, replyTo, edit, reset, send }
}
