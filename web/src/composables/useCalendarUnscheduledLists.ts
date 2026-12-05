import { computed, ref, watch } from 'vue'
import type { GoalListItem } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import { useGoalListsStore } from '@/stores/goal-lists.store'
import { useAppRouteInfo } from '@/composables/useAppRouteInfo'
import { useMainCalendarPlanProject } from '@/composables/useCalendarRouteState'

export function useCalendarUnscheduledLists() {
  const goalListsStore = useGoalListsStore()
  const { projectId, hasProject } = useAppRouteInfo()
  const planProject = useMainCalendarPlanProject()
  const fetched = ref<GoalListItem[]>([])
  let requestId = 0

  watch(() => (hasProject.value ? null : planProject.value), async (goalId) => {
    const currentRequestId = ++requestId
    fetched.value = []
    if (!goalId) return
    const lists = await $tvApi.goalLists.fetchLists({ goalId }).catch(() => null)
    if (currentRequestId === requestId) fetched.value = lists ?? []
  }, { immediate: true })

  const lists = computed(() => (hasProject.value
    ? goalListsStore.lists.filter((list) => list.goalId === projectId.value)
    : fetched.value))

  return { lists }
}
