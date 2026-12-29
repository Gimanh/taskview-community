import { defineStore } from 'pinia'
import type { TvComment, TvTaskCommentsExternal } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import { logError } from '@/helpers/Helper'
import { commentsSyncRetryAfter, isEndpointStatus } from '@/helpers/commentErrors'
import { realtimeConnected } from '@/composables/useCentrifugo/connection'
import { useCommentsStore } from '@/stores/comments.store'
import type {
  CommentsExternalStoreState,
  CommentsExternalSyncOutcome,
  CommentsOutboundRefreshArgs,
  CommentsSyncedArgs,
} from '@/types/comments.types'

const FALLBACK_RELOAD_DELAYS_MS = [4000, 12000]
const OUTBOUND_REFRESH_DELAYS_MS = [5000, 15000]
const MAX_ROOT_REFRESHES = 3

const fallbackTimers = new Map<number, ReturnType<typeof setTimeout>[]>()
const outboundTimers = new Map<number, ReturnType<typeof setTimeout>[]>()

export const useCommentsExternalStore = defineStore('commentsExternal', {
  state: (): CommentsExternalStoreState => ({
    tasks: {},
    syncing: {},
  }),
  getters: {
    of: (state) => (taskId: number): TvTaskCommentsExternal | null => state.tasks[taskId] ?? null,
    isSyncing: (state) => (taskId: number): boolean => state.syncing[taskId] ?? false,
  },
  actions: {
    async fetchExternal(taskId: number): Promise<void> {
      try {
        const external = await $tvApi.comments.external(taskId)
        this.tasks[taskId] = external
        if (external?.reconcile === 'started' && !realtimeConnected.value) this.scheduleFallbackReload(taskId)
      } catch (err) {
        logError(err)
      }
    },

    scheduleFallbackReload(taskId: number) {
      this.clearFallbackReload(taskId)
      const timers = FALLBACK_RELOAD_DELAYS_MS.map((delay) =>
        setTimeout(() => {
          if (taskId in this.tasks) useCommentsStore().reloadThread(taskId)
        }, delay),
      )
      fallbackTimers.set(taskId, timers)
    },

    clearFallbackReload(taskId: number) {
      fallbackTimers.get(taskId)?.forEach(clearTimeout)
      fallbackTimers.delete(taskId)
    },

    clearOutboundRefresh(taskId: number) {
      outboundTimers.get(taskId)?.forEach(clearTimeout)
      outboundTimers.delete(taskId)
    },

    scheduleOutboundRefresh(args: CommentsOutboundRefreshArgs) {
      this.clearOutboundRefresh(args.taskId)
      const timers = OUTBOUND_REFRESH_DELAYS_MS.map((delay) =>
        setTimeout(() => {
          if (realtimeConnected.value) return
          const commentsStore = useCommentsStore()
          for (const rootId of args.rootIds) void commentsStore.refreshRoot({ taskId: args.taskId, rootId })
        }, delay),
      )
      outboundTimers.set(args.taskId, timers)
    },

    async syncExternal(taskId: number): Promise<CommentsExternalSyncOutcome> {
      this.syncing[taskId] = true
      try {
        const result = await $tvApi.comments.syncExternal(taskId)
        const current = this.tasks[taskId]
        if (current) current.syncedAt = result.syncedAt
        if (result.imported + result.updated + result.deleted > 0) useCommentsStore().reloadThread(taskId)
        return { kind: 'result', result }
      } catch (err) {
        if (isEndpointStatus(err, 429)) return { kind: 'throttled', retryAfterSeconds: commentsSyncRetryAfter(err) }
        logError(err)
        if (isEndpointStatus(err, 409)) void this.fetchExternal(taskId)
        return { kind: 'failed' }
      } finally {
        this.syncing[taskId] = false
      }
    },

    async retryExternal(comment: TvComment): Promise<boolean> {
      try {
        useCommentsStore().applyWritten(await $tvApi.comments.retryExternal(comment.id))
        return true
      } catch (err) {
        logError(err)
        return false
      }
    },

    handleSynced(args: CommentsSyncedArgs) {
      const commentsStore = useCommentsStore()
      if (!commentsStore.threadOf(args.taskId)?.loaded) return
      if (args.rootIds && args.rootIds.length <= MAX_ROOT_REFRESHES) {
        for (const rootId of args.rootIds) void commentsStore.refreshRoot({ taskId: args.taskId, rootId })
        if (args.marksChanged) void commentsStore.fetchMarks(args.taskId)
        return
      }
      commentsStore.reloadThread(args.taskId)
    },

    forget(taskId: number) {
      this.clearFallbackReload(taskId)
      this.clearOutboundRefresh(taskId)
      delete this.tasks[taskId]
      delete this.syncing[taskId]
    },
  },
})
