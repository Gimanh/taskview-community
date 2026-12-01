import type { MaybeRefOrGetter, Ref, ShallowRef } from 'vue'
import type { TvComment, TvCommentChangeKind, TvCommentMentionable, TvCommentPage, TvCommentTaskState, TvCommentsConfig, TvFile } from 'taskview-api'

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
