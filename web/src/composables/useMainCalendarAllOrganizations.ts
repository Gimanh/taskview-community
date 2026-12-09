import { computed } from 'vue'
import { createSharedComposable } from '@vueuse/core'
import { useLsRef } from '@/composables/useLsRef'
import { useOrganizationStore } from '@/stores/organization.store'

// Whether the main screen calendar shows the tasks of every organization of the user or of the open one only.
// The choice is a preference of this device, kept across visits. It applies only while the user has several
// organizations: with one left there is nothing to mix and no checkbox to turn it off. The choice itself is
// kept, so it is back once a second organization is
export const useMainCalendarAllOrganizations = createSharedComposable(() => {
  const orgStore = useOrganizationStore()
  const chosen = useLsRef<boolean>('main-calendar-all-organizations', false)

  return computed<boolean>({
    get: () => chosen.value && orgStore.organizations.length > 1,
    set: (all) => {
      chosen.value = all
    },
  })
})
