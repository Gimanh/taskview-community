import { nextTick, ref, toValue, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCommentsStore } from '@/stores/comments.store'
import type { UseCommentFocusArgs } from '@/types/comments.types'

const HIGHLIGHT_MS = 2500

export function useCommentFocus(args: UseCommentFocusArgs) {
  const route = useRoute()
  const router = useRouter()
  const commentsStore = useCommentsStore()
  const highlightedId = ref<number | null>(null)

  const isLoaded = (commentId: number) =>
    !!args.thread.value?.items.some((item) => item.id === commentId || item.replies.some((reply) => reply.id === commentId))

  async function focus(commentId: number) {
    const taskId = toValue(args.taskId)
    const wasLoaded = isLoaded(commentId)
    if (!wasLoaded) await commentsStore.loadAround({ taskId, commentId })
    if (!isLoaded(commentId)) return false

    await nextTick()
    document.getElementById(`comment-${commentId}`)?.scrollIntoView({ behavior: wasLoaded ? 'smooth' : 'auto', block: 'center' })
    highlightedId.value = commentId
    setTimeout(() => {
      if (highlightedId.value === commentId) highlightedId.value = null
    }, HIGHLIGHT_MS)
    return true
  }

  watch(
    () => [route.query.comment, args.thread.value?.loaded] as const,
    ([raw, loaded]) => {
      const commentId = Number(raw)
      if (!loaded || !Number.isInteger(commentId) || commentId <= 0) return
      const query = { ...route.query }
      delete query.comment
      void router.replace({ query })
      void focus(commentId)
    },
    { immediate: true },
  )

  return { highlightedId, focus }
}
