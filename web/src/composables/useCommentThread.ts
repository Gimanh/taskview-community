import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useCommentsStore } from '@/stores/comments.store'

export function useCommentThread(taskId: MaybeRefOrGetter<number>) {
  const commentsStore = useCommentsStore()

  const thread = computed(() => commentsStore.threadOf(toValue(taskId)))
  const items = computed(() => thread.value?.items ?? [])
  const hasOlder = computed(() => !!thread.value?.nextBeforeId)
  const hasNewer = computed(() => !!thread.value?.nextAfterId)
  const total = computed(() =>
    hasOlder.value || hasNewer.value ? 0 : items.value.reduce((sum, item) => sum + (item.deleted ? 0 : 1) + item.replies.length, 0),
  )
  const newestId = computed(() =>
    items.value.reduce((newest, item) => Math.max(newest, item.id, ...item.replies.map((reply) => reply.id)), 0),
  )

  watch([newestId, hasNewer], ([id, behind]) => {
    const lastRead = commentsStore.taskStates[toValue(taskId)]?.lastReadCommentId ?? 0
    if (!behind && id > lastRead) void commentsStore.markRead(toValue(taskId))
  })

  return { thread, items, hasOlder, hasNewer, total, newestId }
}
