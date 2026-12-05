import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useInfiniteScroll, useTimeoutFn } from '@vueuse/core'
import { useTasksStore } from '@/stores/tasks.store'
import { useRateLimitStore } from '@/stores/rate-limit.store'
import { TASKS_LOAD_RETRY_DELAY_MS, TASKS_LOAD_SCROLL_DISTANCE_PX } from './useTasksLoadOnScroll.config'
import type { TasksScrollArea } from './useTasksLoadOnScroll.types'

export function useTasksLoadOnScroll(scrollArea: TasksScrollArea) {
  const tasksStore = useTasksStore()
  const { tasks, loading, fetchRules, loadFailure } = storeToRefs(tasksStore)
  const { blockedUntil } = storeToRefs(useRateLimitStore())
  const paused = ref(false)
  const { start: pause, stop: endPause } = useTimeoutFn(() => {
    paused.value = false
  }, TASKS_LOAD_RETRY_DELAY_MS, { immediate: false })

  const mayAsk = () => !loading.value && !paused.value && !blockedUntil.value && loadFailure.value?.transient !== false
  const canLoadMore = () => mayAsk() && !fetchRules.value.endOfTasks
  const waitingForFirstPage = computed(() => !!loadFailure.value?.transient && tasks.value.length === 0)

  watch(loadFailure, (failure) => {
    endPause()
    // the wait the API named is the pause; without one the page is asked for again after a fixed time
    paused.value = !!failure?.transient && !blockedUntil.value
    if (paused.value) pause()
  }, { flush: 'sync' })

  watch(() => waitingForFirstPage.value && mayAsk(), (retry) => {
    if (retry) void tasksStore.fetchTasks()
  })

  async function loadMore() {
    if (canLoadMore()) await tasksStore.fetchTasks()
  }

  watch(scrollArea, async (area) => {
    if (!area) return
    await nextTick()
    useInfiniteScroll(area.$el, loadMore, { distance: TASKS_LOAD_SCROLL_DISTANCE_PX, canLoadMore })
  })

  return { waitingForFirstPage }
}
