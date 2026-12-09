import { defineStore } from 'pinia'
import type { GoalArgItemAdd, GoalArgItemUpdate, GoalItem } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import type { GoalsStoreState } from '@/types/goals.types'
import { useUserStore } from './user.store'
import { useOrganizationStore } from './organization.store'

// Counts the projects added, changed or removed here, so a list that was loading meanwhile is not trusted
let localChanges = 0
let latestAllGoalsRequest = 0

export const useGoalsStore = defineStore('goals', {
  state: (): GoalsStoreState => ({
    initialized: false,
    loading: false,
    selectedItemId: -1,
    goals: [],
    personalInbox: null,
    allGoals: [],
  }),
  getters: {
    goalMap: (state) => {
      return new Map(state.goals.map((goal) => [goal.id, goal]))
    },

    // A task may belong to another organization than the open one: its project is found among all of them.
    // The open organization's list is the fresher one and wins
    anyGoalMap: (state) => {
      return new Map([...state.allGoals, ...state.goals].map((goal) => [goal.id, goal]))
    },

    selectedGoal: (state) => state.goals.find((goal) => goal.id === state.selectedItemId),

    amIOwner(): boolean {
      const userStore = useUserStore()
      return this.selectedGoal?.owner === userStore.payloadData?.id
    },

    goalIdToName(): Record<number, string> {
      const map: Record<number, string> = {}
      this.goals.forEach((g) => {
        map[g.id] = g.name
      })
      return map
    },
  },
  actions: {
    async fetchPersonalInbox(): Promise<void> {
      const orgStore = useOrganizationStore()
      const personal = orgStore.personalOrg
      if (!personal || this.personalInbox?.organizationId === personal.id) return

      const goals = await $tvApi.goals.fetchGoals(personal.id)
      this.personalInbox = goals?.find((goal) => goal.isInbox && goal.organizationId === personal.id) ?? null
    },

    async fetchGoals(): Promise<void> {
      if (this.loading) return
      this.loading = true
      const orgStore = useOrganizationStore()
      const orgId = orgStore.currentOrg?.id
      const changesBefore = localChanges
      const result = await $tvApi.goals.fetchGoals(orgId)
      if (orgStore.currentOrg?.id !== orgId) {
        // The organization changed while loading — this answer belongs to the previous one.
        this.loading = false
        return this.fetchGoals()
      }
      if (!result) {
        this.loading = false
        return
      }
      if (localChanges !== changesBefore) {
        // The answer was made before that change and would undo it, e.g. drop a project created a moment ago
        this.loading = false
        return this.fetchGoals()
      }
      this.goals = result || []
      this.loading = false
      this.initialized = true
    },

    async fetchAllGoals(): Promise<void> {
      const request = ++latestAllGoalsRequest
      const changesBefore = localChanges
      const result = await $tvApi.goals.fetchGoals()
      if (request !== latestAllGoalsRequest || !result) return
      if (localChanges !== changesBefore) return this.fetchAllGoals()
      this.allGoals = result
    },

    async addGoal(goal: GoalArgItemAdd): Promise<GoalItem | null> {
      const goalWithPermissions = await $tvApi.goals.createGoal(goal)
      if (!goalWithPermissions) return null
      localChanges++
      this.goals.unshift(goalWithPermissions)
      if (this.allGoals.length) this.allGoals.unshift(goalWithPermissions)
      return goalWithPermissions
    },

    async updateGoal(goal: GoalArgItemUpdate): Promise<boolean> {
      const goalWithPermissions = await $tvApi.goals.updateGoal(goal)
      if (!goalWithPermissions) return false
      localChanges++
      const index = this.goals.findIndex((g) => +g.id === +goal.id)
      if (index !== -1) {
        this.goals[index] = goalWithPermissions
      }
      const allIndex = this.allGoals.findIndex((g) => +g.id === +goal.id)
      if (allIndex !== -1) {
        this.allGoals[allIndex] = goalWithPermissions
      }
      return true
    },

    async deleteGoal(goalId: GoalItem['id']): Promise<void> {
      const result = await $tvApi.goals.deleteGoal(goalId)
      if (!result) return
      localChanges++
      const index = this.goals.findIndex((g) => +g.id === +goalId)
      if (index !== -1) {
        this.goals.splice(index, 1)
      }
      this.allGoals = this.allGoals.filter((g) => +g.id !== +goalId)
      return
    },
  },
})
