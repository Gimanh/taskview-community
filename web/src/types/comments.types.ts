import type { MaybeRefOrGetter, Ref, ShallowRef } from 'vue'
import type {
  IntegrationCommentSyncReason,
  IntegrationProvider,
  TvComment,
  TvCommentChangeKind,
  TvCommentCreateArgs,
  TvCommentMentionable,
  TvCommentPage,
  TvCommentTaskState,
  TvCommentUpdateArgs,
  TvCommentsConfig,
  TvFile,
  TvTaskCommentsExternal,
  TvTaskCommentsSyncResult,
} from 'taskview-api'

export type CommentThreadState = {
  items: TvComment[]
  nextBeforeId: number | null
  nextAfterId: number | null
  loading: boolean
  loadingNewer: boolean
  loaded: boolean
  generation: number
}

export type CommentsShowPageArgs = {
  thread: CommentThreadState
  page: TvCommentPage
}

export type CommentsLoadAroundArgs = {
  taskId: number
  commentId: number
}

export type CommentsStoreState = {
  config: TvCommentsConfig | null
  threads: Record<number, CommentThreadState>
  taskStates: Record<number, TvCommentTaskState>
  mentionable: Record<number, TvCommentMentionable[]>
  pinned: Record<number, TvComment[]>
  decisions: Record<number, TvComment[]>
}

export type CommentsRemoteChangeArgs = {
  taskId: number
  commentId: number
  parentId: number | null
  kind: TvCommentChangeKind
}

export type CommentsRemoveArgs = {
  taskId: number
  commentId: number
  parentId: number | null
}

export type CommentMark = 'pinned' | 'decision'

export type CommentMarkView = {
  icon: string
  offIcon: string
  titleKey: string
  markKey: string
  unmarkKey: string
  limitErrorKey: string
  failedErrorKey: string
  testId: string
}

export type CommentsFetchMarkedArgs = {
  taskId: number
  mark: CommentMark
}

export type CommentsSetMarkArgs = {
  comment: TvComment
  mark: CommentMark
  marked: boolean
}

export type CommentMenuTarget = {
  comment: TvComment
  anchor: HTMLElement
}

export type CommentMenuActions = {
  edit: boolean
  pin: boolean
  decide: boolean
  createTask: boolean
  remove: boolean
}

export type CommentMenuContext = {
  open: Ref<boolean>
  target: ShallowRef<CommentMenuTarget | null>
  actionsFor: (comment: TvComment) => CommentMenuActions
  hasActions: (comment: TvComment) => boolean
  show: (target: CommentMenuTarget) => void
}

export type CommentsRefreshRootArgs = {
  taskId: number
  rootId: number
}

export type CommentsSetFollowingArgs = {
  taskId: number
  following: boolean
}

export type CommentsWriteOutcome = {
  comment: TvComment | null
  errorKey: string | null
  errorParams?: Record<string, string>
}

export type CommentsCreateArgs = TvCommentCreateArgs & {
  provider: IntegrationProvider | null
}

export type CommentsUpdateArgs = TvCommentUpdateArgs & {
  provider: IntegrationProvider | null
  imported: boolean
}

export type CommentWriteErrorArgs = {
  err: unknown
  fallback: string
  provider: IntegrationProvider | null
  statusKeys: Partial<Record<number, string>>
}

export type CommentWriteError = {
  errorKey: string
  errorParams?: Record<string, string>
}

export type CommentsSyncedArgs = {
  taskId: number
  rootIds: number[] | null
  marksChanged: boolean
}

export type CommentsExternalStoreState = {
  tasks: Record<number, TvTaskCommentsExternal | null>
  syncing: Record<number, boolean>
}

export type CommentsExternalSyncOutcome =
  | { kind: 'result'; result: TvTaskCommentsSyncResult }
  | { kind: 'throttled'; retryAfterSeconds: number }
  | { kind: 'failed' }

export type CommentComposerSaveArgs = {
  comment: TvComment
  draft: CommentDraft
}

export type CommentComposerCreateArgs = {
  target: CommentComposerTarget | null
  draft: CommentDraft
}

export type CommentComposerReplyHint = {
  provider: string
  posted: boolean
}

export type CommentDraft = {
  body: string
  fileIds: string[]
}

export type CommentEditorSubmit = (draft: CommentDraft) => Promise<boolean>

export type CommentEditorFile = Pick<TvFile, 'id' | 'name' | 'mimeType' | 'sizeBytes'>

export type UseCommentFocusArgs = {
  taskId: MaybeRefOrGetter<number>
  thread: Ref<CommentThreadState | null>
}

export type UseCommentDraftFilesArgs = {
  goalId: MaybeRefOrGetter<number>
  files: Ref<CommentEditorFile[]>
}

export type CommentComposerTarget = {
  type: 'reply' | 'edit'
  comment: TvComment
}

export type UseCommentComposerArgs = {
  taskId: () => number
  external: () => TvTaskCommentsExternal | null
  focus: () => void
  onPosted: (comment: TvComment) => void
}

export type UseCommentScrollArgs = {
  scroller: Ref<HTMLElement | null>
  newestId: Ref<number>
  hasNewer: Ref<boolean>
  loadOlder: () => Promise<boolean>
  loadNewer: () => Promise<boolean>
  loadLatest: () => Promise<boolean>
}

export type CommentSyncReasonArgs = {
  reason: IntegrationCommentSyncReason | null
  provider: IntegrationProvider
}

export type CommentsOutboundRefreshArgs = {
  taskId: number
  rootIds: number[]
}
