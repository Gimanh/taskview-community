import { ref, watch } from 'vue'
import { $tvApi } from '@/plugins/axios'
import type { CollaborationRole } from '@/types/collaboration-roles.types'
import type { ProjectRolesSource } from './useProjectRoles.types'

/** Roles of one project, kept apart from the collaboration section's store, which follows the project on screen. */
export function useProjectRoles(projectId: ProjectRolesSource) {
  const roles = ref<CollaborationRole[]>([])
  const loading = ref(false)

  watch(projectId, async (id) => {
    roles.value = []
    loading.value = !!id
    if (!id) return
    const loaded = await $tvApi.collaboration.fetchRolesForGoal(id)
    if (projectId() !== id) return
    roles.value = loaded ?? []
    loading.value = false
  }, { immediate: true })

  return { roles, loading }
}
