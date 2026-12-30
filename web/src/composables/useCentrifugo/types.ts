import type { ImportJobProgress, ImportJobStatus, Notification, TimeEntryItem, TvCommentChangeKind } from 'taskview-api'

export type RealtimeEventMap = {
  'notification': {
    event: 'notification'
    notification: Notification
    goalId: number | null
    goalListId: number | null
  }
  'goals.changed': {
    event: 'goals.changed'
    goalId: number
  }
  'time-entry.started': {
    event: 'time-entry.started'
    entry: TimeEntryItem
  }
  'time-entry.stopped': {
    event: 'time-entry.stopped'
    entry: TimeEntryItem
    durationSeconds: number
  }
  'time-entry.created': {
    event: 'time-entry.created'
    entry: TimeEntryItem
  }
  'time-entry.updated': {
    event: 'time-entry.updated'
    entry: TimeEntryItem
    changes: Record<string, unknown>
  }
  'time-entry.deleted': {
    event: 'time-entry.deleted'
    entryId: number
    taskId: number
  }
  // Ids only: the client refetches its own working time records through REST
  'work-time.changed': {
    event: 'work-time.changed'
    organizationId: number
    sessionId: number
    action: string
  }
  // Ids only: task fields are permission-gated per role, so the payload never
  // carries content — the client fetches the task through REST.
  'recurrence.instanceCreated': {
    event: 'recurrence.instanceCreated'
    goalId: number
    ruleId: number
    taskId: number
  }
  'files.changed': {
    event: 'files.changed'
    goalId: number
    taskIds: number[]
  }
  'tags.changed': {
    event: 'tags.changed'
    goalId: number
  }
  'tasks.changed': {
    event: 'tasks.changed'
    goalId: number
    taskIds: number[]
    kind: RealtimeTaskChangeKind
  }
  'comments.changed': {
    event: 'comments.changed'
    goalId: number
    taskId: number
    commentId: number
    parentId: number | null
    kind: TvCommentChangeKind
  }
  'comments.synced': {
    event: 'comments.synced'
    goalId: number
    taskId: number
    rootIds: number[] | null
    marksChanged: boolean
  }
  'import.progress': {
    event: 'import.progress'
    jobId: number
    progress: ImportJobProgress
  }
  'import.finished': {
    event: 'import.finished'
    jobId: number
    status: ImportJobStatus
  }
}

export type RealtimeTaskChangeKind = 'created' | 'updated' | 'deleted'

export type RealtimeTaskRefresh = {
  taskId: number
  goalId: number
  created: boolean
}

export type RealtimeEvent = RealtimeEventMap[keyof RealtimeEventMap]

export type RealtimeHandler<T extends keyof RealtimeEventMap> = (data: RealtimeEventMap[T]) => void
