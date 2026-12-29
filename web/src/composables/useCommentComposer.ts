import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useCommentsStore } from '@/stores/comments.store'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type {
  CommentComposerCreateArgs,
  CommentComposerReplyHint,
  CommentComposerSaveArgs,
  CommentComposerTarget,
  CommentDraft,
  UseCommentComposerArgs,
} from '@/types/comments.types'

export function useCommentComposer(args: UseCommentComposerArgs) {
  const { t } = useI18n()
  const toast = useToast()
  const commentsStore = useCommentsStore()

  const target = ref<CommentComposerTarget | null>(null)
  const postExternal = ref(false)

  const canPostExternal = computed(() => args.external()?.sending.canPost ?? false)
  const showExternalSwitch = computed(() => canPostExternal.value && target.value?.type !== 'edit')

  const resetPostExternal = () => {
    postExternal.value = canPostExternal.value && (args.external()?.sending.defaultOn ?? false)
  }
  watch(() => [args.taskId(), canPostExternal.value, args.external()?.sending.defaultOn] as const, resetPostExternal, { immediate: true })

  const submitLabel = computed(() => {
    if (target.value?.type === 'edit') return t('common.save')
    return target.value?.type === 'reply' ? t('comments.reply') : t('comments.send')
  })
  const placeholder = computed(() => (target.value?.type === 'reply' ? t('comments.replyPlaceholder') : t('comments.placeholder')))
  const editorKey = computed(() => (target.value?.type === 'edit' ? `edit-${target.value.comment.id}` : 'compose'))

  const replyHint = computed<CommentComposerReplyHint | null>(() => {
    const external = args.external()
    if (!external || target.value?.type !== 'reply') return null
    const posted = canPostExternal.value && postExternal.value
    if (!posted && !target.value.comment.external) return null
    return { provider: INTEGRATION_PROVIDERS[external.provider].label, posted }
  })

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
    const outcome = current?.type === 'edit' ? await save({ comment: current.comment, draft }) : await create({ target: current, draft })
    if (outcome.errorKey) toast.add({ title: t(outcome.errorKey, outcome.errorParams ?? {}), color: 'error' })
    if (outcome.comment) reset()
    if (outcome.comment && current?.type !== 'edit') {
      resetPostExternal()
      args.onPosted(outcome.comment)
    }
    return outcome.comment !== null
  }

  function save({ comment, draft }: CommentComposerSaveArgs) {
    return commentsStore.update({
      commentId: comment.id,
      body: draft.body,
      fileIds: draft.fileIds,
      provider: comment.external?.provider ?? comment.outbound?.provider ?? null,
      imported: !!comment.external,
    })
  }

  function create({ target: current, draft }: CommentComposerCreateArgs) {
    const external = args.external()
    const sendOut = canPostExternal.value && postExternal.value
    return commentsStore.create({
      taskId: args.taskId(),
      parentId: current?.type === 'reply' ? current.comment.id : null,
      body: draft.body,
      fileIds: draft.fileIds,
      postExternal: sendOut,
      provider: external?.provider ?? null,
    })
  }

  return { target, postExternal, showExternalSwitch, replyHint, submitLabel, placeholder, editorKey, replyTo, edit, reset, send }
}
