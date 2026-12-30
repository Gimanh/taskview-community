<template>
  <UDashboardSidebar
    id="default"
    v-model:open="isSidebarOpen"
    :default-size="20"
    class="bg-elevated/25"
    :class="isSidebarCollapsed ? 'overflow-hidden min-w-0 w-0 transition-[width] duration-200 linear' : 'transition-[width] duration-200 linear'"
    :ui="{ footer: 'lg:border-t lg:border-default' }"
  >
    <div class="flex flex-col gap-4 h-full">
      <div class="flex items-center justify-between px-1 gap-2">
        <TvGoalLikeItem
          :to="{ name: 'user' }"
          variant="taskview"
          class="flex-1"
        >
          {{ t('main') }}
        </TvGoalLikeItem>
        <WorkTimeClock />
        <ActiveTimerIndicator />
        <NotificationBell />
      </div>

      <SearchActivator />
      <div class="flex items-stretch gap-2">
        <SidebarInboxLink class="flex-1" />
        <SidebarDefaultProjectLink />
      </div>

      <USeparator />

      <SidebarProjectSelect />
      <SidebarTools />
      <ProjectAddInput
        :placeholder="t('projects.createNew')"
        @add="handleAddProject"
      />

      <div class="flex-1" />

      <SidebarWorkspaceLinks />
      <SidebarOrgSelect />
    </div>

    <template #footer="{ collapsed }">
      <UserMenu :collapsed="collapsed" />
    </template>
  </UDashboardSidebar>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useDashboard } from '@/composables/useDashboard'
import { useProjectRoute } from '@/composables/useProjectRoute'
import { useGoalsStore } from '@/stores/goals.store'
import { useOrganizationStore } from '@/stores/organization.store'
import SearchActivator from '@/components/features/main/screen-main/parts/SearchActivator.vue'
import ProjectAddInput from '@/components/features/projects/parts/ProjectAddInput.vue'
import UserMenu from '@/components/UserMenu.vue'
import TvGoalLikeItem from '@/components/features/base/TvGoalLikeItem.vue'
import ActiveTimerIndicator from '@/components/ActiveTimerIndicator.vue'
import WorkTimeClock from '@/components/features/work-time/WorkTimeClock.vue'
import NotificationBell from '@/components/NotificationBell.vue'
import SidebarInboxLink from '@/components/sidebars/SidebarInboxLink.vue'
import SidebarDefaultProjectLink from '@/components/sidebars/SidebarDefaultProjectLink.vue'
import SidebarWorkspaceLinks from '@/components/sidebars/SidebarWorkspaceLinks.vue'
import SidebarProjectSelect from './dashboard-second/SidebarProjectSelect.vue'
import SidebarTools from './dashboard-second/SidebarTools.vue'
import SidebarOrgSelect from './dashboard-second/SidebarOrgSelect.vue'

const { t } = useI18n()
const router = useRouter()
const { projectRoute } = useProjectRoute()
const { isSidebarOpen, isSidebarCollapsed } = useDashboard()
const goalsStore = useGoalsStore()
const orgStore = useOrganizationStore()

async function handleAddProject(name: string) {
  const newProject = await goalsStore.addGoal({
    name,
    ...(orgStore.currentOrg && { organizationId: orgStore.currentOrg.id }),
  })
  if (newProject) {
    router.push(projectRoute(newProject))
  }
}
</script>
