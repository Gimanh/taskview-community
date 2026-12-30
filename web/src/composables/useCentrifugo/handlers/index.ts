import type { RealtimeEventMap, RealtimeHandler } from '../types'
import { handleNotification } from './notification'
import { handleGoalsChanged } from './goals-changed'
import { handleRecurrenceInstanceCreated } from './recurrence'
import { handleFilesChanged } from './files'
import { handleTagsChanged } from './tags'
import { handleTasksChanged } from './tasks'
import { handleCommentsChanged, handleCommentsSynced } from './comments'
import { handleImportFinished, handleImportProgress } from './import'
import {
  handleTimeEntryCreated,
  handleTimeEntryDeleted,
  handleTimeEntryStarted,
  handleTimeEntryStopped,
  handleTimeEntryUpdated,
} from './time-entry'
import { handleWorkTimeChanged } from './work-time'

export const eventHandlers: { [K in keyof RealtimeEventMap]: RealtimeHandler<K> } = {
  'notification': handleNotification,
  'goals.changed': handleGoalsChanged,
  'time-entry.started': handleTimeEntryStarted,
  'time-entry.stopped': handleTimeEntryStopped,
  'time-entry.created': handleTimeEntryCreated,
  'time-entry.updated': handleTimeEntryUpdated,
  'time-entry.deleted': handleTimeEntryDeleted,
  'work-time.changed': handleWorkTimeChanged,
  'recurrence.instanceCreated': handleRecurrenceInstanceCreated,
  'files.changed': handleFilesChanged,
  'tags.changed': handleTagsChanged,
  'tasks.changed': handleTasksChanged,
  'comments.changed': handleCommentsChanged,
  'comments.synced': handleCommentsSynced,
  'import.progress': handleImportProgress,
  'import.finished': handleImportFinished,
}
