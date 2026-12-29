import { defineStore } from 'pinia'
import { isAxiosError } from 'axios'
import type { TvComment, TvCommentMentionable } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import { logError } from '@/helpers/Helper'
import { COMMENT_MARKS } from '@/helpers/commentMarks'
import { commentWriteError, isEndpointStatus } from '@/helpers/commentErrors'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type {
  CommentThreadState,
  CommentsCreateArgs,
  CommentsLoadAroundArgs,
  CommentsRefreshRootArgs,
  CommentsRemoteChangeArgs,
  CommentsRemoveArgs,
  CommentsSetFollowingArgs,
  CommentsFetchMarkedArgs,
  CommentsSetMarkArgs,
  CommentsShowPageArgs,
  CommentsStoreState,
  CommentsUpdateArgs,
  CommentsWriteOutcome,
} from '@/types/comments.types'

const PAGE_SIZE = 20
const DEFAULT_CONFIG = { maxBodyLength: 5000, maxFiles: 5 }

export const useCommentsStore = defineStore('comments', {
  state: (): CommentsStoreState => ({
    config: null,
    threads: {},
    taskStates: {},
    mentionable: {},
    pinned: {},
    decisions: {},
  }),
  getters: {
    limits: (state) => state.config ?? DEFAULT_CONFIG,
    threadOf: (state) => (taskId: number): CommentThreadState | null => state.threads[taskId] ?? null,
    mentionableFor: (state) => (taskId: number): TvCommentMentionable[] => state.mentionable[taskId] ?? [],
    pinnedOf: (state) => (taskId: number): TvComment[] => state.pinned[taskId] ?? [],
    decisionsOf: (state) => (taskId: number): TvComment[] => state.decisions[taskId] ?? [],
    isFollowing: (state) => (taskId: number): boolean => state.taskStates[taskId]?.following ?? false,
  },
  actions: {
    async fetchConfig(): Promise<void> {
      if (this.config) return
      const config = await $tvApi.comments.config().catch(logError)
      if (config) this.config = config
    },

    async fetchThread(taskId: number): Promise<boolean> {
      const thread = this.ensureThread(taskId)
      thread.loading = true
      const page = await $tvApi.comments
        .list({ taskId, limit: PAGE_SIZE })
        .catch(logError)
        .finally(() => {
          thread.loading = false
        })
      if (!page) return false
      this.showPage({ thread, page })
      return true
    },

    async loadAround(args: CommentsLoadAroundArgs): Promise<boolean> {
      const thread = this.threads[args.taskId]
      if (!thread) return false
      const page = await $tvApi.comments.list({ taskId: args.taskId, limit: PAGE_SIZE, aroundId: args.commentId }).catch(logError)
      if (!page || this.threads[args.taskId] !== thread) return false
      this.showPage({ thread, page })
      return true
    },

    async loadOlder(taskId: number): Promise<boolean> {
      const thread = this.threads[taskId]
      if (!thread || thread.loading || thread.nextBeforeId === null) return false
      const { generation } = thread
      thread.loading = true
      const page = await $tvApi.comments
        .list({ taskId, limit: PAGE_SIZE, beforeId: thread.nextBeforeId })
        .catch(logError)
        .finally(() => {
          thread.loading = false
        })
      if (!page || thread.generation !== generation) return false
      const known = new Set(thread.items.map((item) => item.id))
      thread.items = [...page.items.filter((item) => !known.has(item.id)), ...thread.items]
      thread.nextBeforeId = page.nextBeforeId
      return true
    },

    async loadNewer(taskId: number): Promise<boolean> {
      const thread = this.threads[taskId]
      if (!thread || thread.loadingNewer || thread.nextAfterId === null) return false
      const { generation } = thread
      thread.loadingNewer = true
      const page = await $tvApi.comments
        .list({ taskId, limit: PAGE_SIZE, afterId: thread.nextAfterId })
        .catch(logError)
        .finally(() => {
          thread.loadingNewer = false
        })
      if (!page || thread.generation !== generation) return false
      const known = new Set(thread.items.map((item) => item.id))
      thread.items = [...thread.items, ...page.items.filter((item) => !known.has(item.id))]
      thread.nextAfterId = page.nextAfterId
      return true
    },

    async create(args: CommentsCreateArgs): Promise<CommentsWriteOutcome> {
      try {
        const comment = await $tvApi.comments.create(args)
        if (comment.parentId === null && this.threads[args.taskId]?.nextAfterId) await this.fetchThread(args.taskId)
        else this.applyWritten(comment)
        const state = this.taskStates[args.taskId]
        if (state) this.taskStates[args.taskId] = { following: state.following, lastReadCommentId: comment.id }
        void this.fetchTaskState(args.taskId)
        return { comment, errorKey: null }
      } catch (err) {
        const parentGone = isEndpointStatus(err, 400) ? await this.importedParentGone(args) : null
        if (parentGone) {
          logError(err)
          return { comment: null, errorKey: 'comments.errors.parentDeletedExternal', errorParams: parentGone }
        }
        const statusKeys = args.postExternal
          ? { 403: 'comments.errors.externalForbidden', 409: 'comments.errors.externalUnavailable', 429: 'comments.errors.externalRateLimited' }
          : {}
        return { comment: null, ...commentWriteError({ err, fallback: 'comments.errors.sendFailed', provider: args.provider, statusKeys }) }
      }
    },

    async importedParentGone(args: CommentsCreateArgs): Promise<Record<string, string> | null> {
      const parent = this.threads[args.taskId]?.items.find((item) => item.id === args.parentId)
      if (!parent?.external) return null
      await this.refreshRoot({ taskId: args.taskId, rootId: parent.id })
      const current = this.threads[args.taskId]?.items.find((item) => item.id === parent.id)
      if (current && !current.deleted) return null
      return { provider: INTEGRATION_PROVIDERS[parent.external.provider].label }
    },

    async update(args: CommentsUpdateArgs): Promise<CommentsWriteOutcome> {
      try {
        const comment = await $tvApi.comments.update(args)
        this.applyWritten(comment)
        if (comment.pinnedAt) void this.fetchMarked({ taskId: comment.taskId, mark: 'pinned' })
        if (comment.decidedAt) void this.fetchMarked({ taskId: comment.taskId, mark: 'decision' })
        return { comment, errorKey: null }
      } catch (err) {
        const outboundKeys = args.provider ? { 403: 'comments.errors.externalForbidden', 429: 'comments.errors.externalRateLimited' } : {}
        const statusKeys = args.imported ? { 409: 'comments.errors.externalReadOnly' } : outboundKeys
        return { comment: null, ...commentWriteError({ err, fallback: 'comments.errors.saveFailed', provider: args.provider, statusKeys }) }
      }
    },

    async remove(args: CommentsRemoveArgs): Promise<boolean> {
      const done = await $tvApi.comments.remove(args.commentId).then(() => true).catch(logError)
      if (!done) return false
      await this.refreshRoot({ taskId: args.taskId, rootId: args.parentId ?? args.commentId })
      const listed = [...this.pinnedOf(args.taskId), ...this.decisionsOf(args.taskId)]
      if (listed.some((comment) => comment.id === args.commentId)) void this.fetchMarks(args.taskId)
      return true
    },

    async fetchMarked(args: CommentsFetchMarkedArgs): Promise<void> {
      const { taskId } = args
      if (args.mark === 'pinned') {
        const pinned = await $tvApi.comments.pinned(taskId).catch(logError)
        if (pinned) this.pinned[taskId] = pinned
        return
      }
      const decisions = await $tvApi.comments.decisions(taskId).catch(logError)
      if (decisions) this.decisions[taskId] = decisions
    },

    async fetchMarks(taskId: number): Promise<void> {
      await Promise.all([this.fetchMarked({ taskId, mark: 'pinned' }), this.fetchMarked({ taskId, mark: 'decision' })])
    },

    async setMark(args: CommentsSetMarkArgs): Promise<string | null> {
      const { comment, mark, marked } = args
      try {
        if (mark === 'pinned') await $tvApi.comments.setPinned({ commentId: comment.id, pinned: marked })
        else await $tvApi.comments.setDecision({ commentId: comment.id, decided: marked })
      } catch (err) {
        logError(err)
        const view = COMMENT_MARKS[mark]
        return isAxiosError(err) && err.response?.status === 400 ? view.limitErrorKey : view.failedErrorKey
      }
      await Promise.all([
        this.refreshRoot({ taskId: comment.taskId, rootId: comment.parentId ?? comment.id }),
        this.fetchMarked({ taskId: comment.taskId, mark }),
      ])
      return null
    },

    async fetchTaskState(taskId: number): Promise<void> {
      const state = await $tvApi.comments.taskState(taskId).catch(logError)
      if (state) this.taskStates[taskId] = state
    },

    async markRead(taskId: number): Promise<void> {
      const state = await $tvApi.comments.setTaskState({ taskId, read: true }).catch(logError)
      if (state) this.taskStates[taskId] = state
    },

    async setFollowing(args: CommentsSetFollowingArgs): Promise<boolean> {
      const state = await $tvApi.comments.setTaskState(args).catch(logError)
      if (!state) return false
      this.taskStates[args.taskId] = state
      return true
    },

    async fetchMentionable(taskId: number): Promise<void> {
      const users = await $tvApi.comments.mentionable(taskId).catch(logError)
      if (users) this.mentionable[taskId] = users
    },

    handleRemoteChange(args: CommentsRemoteChangeArgs) {
      if (!this.threads[args.taskId]?.loaded) return
      void this.refreshRoot({ taskId: args.taskId, rootId: args.parentId ?? args.commentId })
      if (args.kind === 'pinned') void this.fetchMarked({ taskId: args.taskId, mark: 'pinned' })
      else if (args.kind === 'decided') void this.fetchMarked({ taskId: args.taskId, mark: 'decision' })
      else if (args.kind !== 'created') void this.fetchMarks(args.taskId)
      if (args.kind === 'created' || args.kind === 'updated') void this.fetchTaskState(args.taskId)
    },

    refreshLoaded() {
      for (const id of Object.keys(this.threads)) this.reloadThread(Number(id))
    },

    reloadThread(taskId: number) {
      const thread = this.threads[taskId]
      if (!thread?.loaded) return
      const middle = thread.items[Math.floor(thread.items.length / 2)]
      if (thread.nextAfterId !== null && middle) void this.loadAround({ taskId, commentId: middle.id })
      else void this.fetchThread(taskId)
      void this.fetchMarks(taskId)
    },

    forget(taskId: number) {
      delete this.threads[taskId]
      delete this.taskStates[taskId]
      delete this.mentionable[taskId]
      delete this.pinned[taskId]
      delete this.decisions[taskId]
    },

    async refreshRoot(args: CommentsRefreshRootArgs): Promise<void> {
      const thread = this.threads[args.taskId]
      if (!thread) return
      try {
        this.upsertRoot(await $tvApi.comments.getById(args.rootId))
      } catch (err) {
        if (isAxiosError(err) && err.response?.status === 404) {
          thread.items = thread.items.filter((item) => item.id !== args.rootId)
        } else {
          logError(err)
        }
      }
    },

    applyWritten(comment: TvComment) {
      if (comment.parentId === null) {
        this.upsertRoot(comment)
        return
      }
      const root = this.threads[comment.taskId]?.items.find((item) => item.id === comment.parentId)
      if (!root) return
      const index = root.replies.findIndex((reply) => reply.id === comment.id)
      if (index === -1) root.replies.push(comment)
      else root.replies[index] = comment
    },

    upsertRoot(root: TvComment) {
      const thread = this.threads[root.taskId]
      if (!thread) return
      const index = thread.items.findIndex((item) => item.id === root.id)
      if (index !== -1) {
        thread.items[index] = root
        return
      }
      const oldest = thread.items[0]?.id
      const newest = thread.items[thread.items.length - 1]?.id
      if (thread.nextBeforeId !== null && oldest !== undefined && root.id < oldest) return
      if (thread.nextAfterId !== null && newest !== undefined && root.id > newest) return
      thread.items = [...thread.items, root].sort((a, b) => a.id - b.id)
    },

    showPage(args: CommentsShowPageArgs) {
      const { thread, page } = args
      thread.items = page.items
      thread.nextBeforeId = page.nextBeforeId
      thread.nextAfterId = page.nextAfterId
      thread.loaded = true
      thread.generation++
    },

    ensureThread(taskId: number): CommentThreadState {
      if (!this.threads[taskId]) {
        this.threads[taskId] = {
          items: [],
          nextBeforeId: null,
          nextAfterId: null,
          loading: false,
          loadingNewer: false,
          loaded: false,
          generation: 0,
        }
      }
      return this.threads[taskId]
    },
  },
})
