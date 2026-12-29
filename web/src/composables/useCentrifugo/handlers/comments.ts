import { useCommentsStore } from '@/stores/comments.store'
import { useCommentsExternalStore } from '@/stores/commentsExternal.store'
import type { RealtimeEventMap } from '../types'

export function handleCommentsChanged(data: RealtimeEventMap['comments.changed']) {
  useCommentsStore().handleRemoteChange({
    taskId: data.taskId,
    commentId: data.commentId,
    parentId: data.parentId,
    kind: data.kind,
  })
}

export function handleCommentsSynced(data: RealtimeEventMap['comments.synced']) {
  useCommentsExternalStore().handleSynced({
    taskId: data.taskId,
    rootIds: data.rootIds,
    marksChanged: data.marksChanged,
  })
}
