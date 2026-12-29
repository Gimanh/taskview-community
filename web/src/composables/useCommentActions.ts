import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { ALL_TASKS_LIST_ID, type TvComment } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import { logError } from '@/helpers/Helper'
import { commentFirstLine } from '@/helpers/commentText'
import { useCommentsStore } from '@/stores/comments.store'
import { useTasksStore } from '@/stores/tasks.store'
import { useTaskDetailPanel } from '@/composables/useTaskDetailPanel'
import { useCommentAuthorName } from '@/composables/useCommentDisplayAuthor'
import type { CommentsSetMarkArgs } from '@/types/comments.types'

export function useCommentActions() {
  const { t } = useI18n()
  const toast = useToast()
  const route = useRoute()
  const commentsStore = useCommentsStore()
  const tasksStore = useTasksStore()
  const { openTask } = useTaskDetailPanel()
  const { plainNameOf } = useCommentAuthorName()
  const busy = ref(false)

  async function setMark(args: CommentsSetMarkArgs) {
    busy.value = true
    const errorKey = await commentsStore.setMark(args)
    busy.value = false
    if (errorKey) toast.add({ title: t(errorKey), color: 'error' })
  }

  async function createTask(comment: TvComment) {
    const source = tasksStore.selectedTask?.id === comment.taskId ? tasksStore.selectedTask : null
    if (!source) return
    const draft = {
      goalId: source.goalId,
      goalListId: source.goalListId,
      description: commentFirstLine(comment.body) || t('comments.taskTitleFallback', { name: plainNameOf(comment) }),
      note: comment.body,
    }

    const shownProject = Number(route.params.projectId) === source.goalId
    const shownList = Number(route.params.listId)
    const inShownList = shownProject && (shownList === ALL_TASKS_LIST_ID || shownList === source.goalListId)

    busy.value = true
    const task = inShownList ? await tasksStore.addTask(draft) : await $tvApi.tasks.createTask(draft).catch(logError)
    busy.value = false
    if (!task) {
      toast.add({ title: t('comments.errors.taskFailed'), color: 'error' })
      return
    }
    toast.add({
      title: t('comments.taskCreated'),
      description: task.description,
      color: 'success',
      actions: [{ label: t('comments.openTask'), color: 'neutral', variant: 'soft', onClick: () => void openTask(task.id) }],
    })
  }

  return { busy, setMark, createTask }
}
