import { computed, onBeforeUnmount, watch } from 'vue'
import type { TvComment } from 'taskview-api'
import { useCommentsStore } from '@/stores/comments.store'
import { useCommentsExternalStore } from '@/stores/commentsExternal.store'
import { useUserStore } from '@/stores/user.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { realtimeConnected } from '@/composables/useCentrifugo/connection'

export function useCommentExternal(taskId: () => number) {
  const store = useCommentsExternalStore()
  const commentsStore = useCommentsStore()
  const userStore = useUserStore()
  const { canViewComments } = useGoalPermissions()

  const external = computed(() => store.of(taskId()))

  const isOwnSending = (comment: TvComment) =>
    comment.outbound?.status === 'sending' && comment.author?.id === userStore.payloadData?.id
  const sendingRootIds = computed(() =>
    (commentsStore.threadOf(taskId())?.items ?? [])
      .filter((root) => isOwnSending(root) || root.replies.some(isOwnSending))
      .map((root) => root.id),
  )

  watch(
    () => [taskId(), canViewComments.value] as const,
    ([id, allowed], previous) => {
      if (previous && previous[0] !== id) store.forget(previous[0])
      if (allowed) void store.fetchExternal(id)
    },
    { immediate: true },
  )

  watch(
    () => sendingRootIds.value.join(','),
    (key) => {
      if (key && !realtimeConnected.value) store.scheduleOutboundRefresh({ taskId: taskId(), rootIds: sendingRootIds.value })
    },
  )

  onBeforeUnmount(() => store.forget(taskId()))

  return { external }
}
