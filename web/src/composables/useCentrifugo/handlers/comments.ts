import { useCommentsStore } from '@/stores/comments.store'
import type { RealtimeEventMap } from '../types'

export function handleCommentsChanged(data: RealtimeEventMap['comments.changed']) {
  useCommentsStore().handleRemoteChange({
    taskId: data.taskId,
    commentId: data.commentId,
    parentId: data.parentId,
    kind: data.kind,
  })
}
