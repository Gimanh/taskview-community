import { defineStore } from 'pinia'
import type {
  CollaborationArgAddUser,
  CollaborationArgDeleteUser,
  CollaborationArgToggleUserRoles,
  GoalItem,
} from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import type {
  CollaborationInviteWithRolesArgs,
  CollaborationInviteWithRolesResult,
  CollaborationStore,
} from '@/types/collaboration.types'
import { useOrganizationStore } from './organization.store'

export const useCollaborationStore = defineStore('collaboration', {
  state(): CollaborationStore {
    return {
      users: [],
      allUsers: [],
    }
  },

  getters: {
    userMap: (state) => {
      return new Map(state.allUsers.map((user) => [user.id, user]))
    },
  },

  actions: {
    /**
         * Fetch all users for collaboration
         * we use it in the main screen to show the users
         * in the assignees section for tasks
         */
    async fetchAllCollaborationUsers(): Promise<void> {
      const orgStore = useOrganizationStore()
      const users = await $tvApi.collaboration
        .fetchAllUsers(orgStore.currentOrg?.id)
        .catch((err) => console.log(err))
      if (!users) return
      this.allUsers = users
    },
    
    /**
         * Fetch users for a specific goal for collaboration section
         */
    async fetchCollaborationUsersForGoal(goalId: GoalItem['id']): Promise<void> {
      const users = await $tvApi.collaboration.fetchUsersForGoal(goalId)
      if (!users) return
      this.users = users
    },

    async addCollaborationUser(data: CollaborationArgAddUser): Promise<boolean> {
      const result = await $tvApi.collaboration.inviteUserToGoal(data)
      if (!result) return false
      this.users.push(result)
      this.allUsers.push(result)
      return true
    },

    /** Invites a person into any project, not only the one open in the collaboration section, and gives them roles. */
    async inviteUserWithRoles(data: CollaborationInviteWithRolesArgs): Promise<CollaborationInviteWithRolesResult> {
      const user = await $tvApi.collaboration.inviteUserToGoal({ goalId: data.goalId, email: data.email })
      if (!user) return 'failed'
      const roles = data.roles.length
        ? await $tvApi.collaboration.toggleUserRoles({ userId: user.id, goalId: data.goalId, roles: data.roles })
        : []
      if (roles) user.roles = roles
      this.allUsers.push(user)
      if (this.users.some((member) => member.goalId === data.goalId)) this.users.push(user)
      return roles ? 'invited' : 'rolesFailed'
    },

    async deleteUserFromCollaboration(data: CollaborationArgDeleteUser): Promise<void> {
      const result = await $tvApi.collaboration.deleteUserFromGoal(data)
      if (!result) return
      this.users = this.users.filter((usr) => usr.id !== data.id)
      this.allUsers = this.allUsers.filter((usr) => !(usr.id === data.id && usr.goalId === data.goalId))
    },

    async toggleUserRole(data: CollaborationArgToggleUserRoles) {
      const roles = await $tvApi.collaboration.toggleUserRoles(data)
      if (!roles) return
      const user = this.users.find((us) => us.id === data.userId)
      if (user && roles) {
        user.roles = roles
      }
    },
  },
})
