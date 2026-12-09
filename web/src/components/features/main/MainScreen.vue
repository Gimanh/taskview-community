<template>
  <UDashboardPanel
    id="main-screen"
  >
    <template #header>
      <UDashboardNavbar :title="t('main')">
        <template #leading>
          <TvCollapseSidebarDesktop />
        </template>
        <template #right>
          <div
            v-if="view === 'calendar' && showCalendarFilters"
            class="hidden items-center gap-2 lg:flex"
          >
            <MainCalendarFilters />
          </div>
          <UButton
            v-if="view === 'calendar'"
            icon="i-lucide-filter"
            :color="showCalendarFilters || calendarFilters.isFiltered.value || allOrganizations ? 'primary' : 'neutral'"
            variant="soft"
            size="md"
            class="shrink-0"
            :aria-label="t('filters.title')"
            :aria-pressed="showCalendarFilters"
            data-testid="main-calendar-filters-toggle"
            @click="showCalendarFilters = !showCalendarFilters"
          />
          <UFieldGroup size="md">
            <UButton
              icon="i-lucide-list"
              :color="view === 'list' ? 'primary' : 'neutral'"
              :variant="view === 'list' ? 'soft' : 'ghost'"
              square
              @click="view = 'list'"
            />
            <UButton
              icon="i-lucide-layout-grid"
              :color="view === 'widgets' ? 'primary' : 'neutral'"
              :variant="view === 'widgets' ? 'soft' : 'ghost'"
              square
              @click="view = 'widgets'"
            />
            <UButton
              icon="i-lucide-calendar-days"
              :color="view === 'calendar' ? 'primary' : 'neutral'"
              :variant="view === 'calendar' ? 'soft' : 'ghost'"
              square
              :aria-label="t('calendar.title')"
              data-testid="main-view-calendar"
              @click="view = 'calendar'"
            />
            <UButton
              icon="i-lucide-layout-dashboard"
              :color="view === 'dashboard' ? 'primary' : 'neutral'"
              :variant="view === 'dashboard' ? 'soft' : 'ghost'"
              square
              :aria-label="t('contextMenu.dashboard')"
              :aria-pressed="view === 'dashboard'"
              data-testid="main-view-dashboard"
              @click="view = 'dashboard'"
            />
          </UFieldGroup>
        </template>
      </UDashboardNavbar>
      <div
        v-if="view === 'calendar' && showCalendarFilters"
        class="overflow-x-auto border-b border-default px-3 py-2 lg:hidden"
      >
        <div class="flex w-fit items-center gap-2">
          <MainCalendarFilters />
        </div>
      </div>
    </template>

    <template #body>
      <DesktopScreen v-if="view === 'widgets'" />
      <MainCalendar v-else-if="view === 'calendar'" />
      <MainDashboard v-else-if="view === 'dashboard'" />
      <DashboardList v-else />
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import TvCollapseSidebarDesktop from '@/components/features/base/TvCollapseSidebarDesktop.vue'
import { useLsRef } from '@/composables/useLsRef'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useBaseScreenStore } from '@/stores/base-screen.store'
import { useCollaborationStore } from '@/stores/collaboration.store'
import DesktopScreen from './screen-main/DesktopScreen.vue'
import DashboardList from './screen-main/DashboardList.vue'
import MainCalendar from './screen-main/calendar/MainCalendar.vue'
import MainDashboard from './screen-main/dashboard/MainDashboard.vue'
import MainCalendarFilters from './screen-main/calendar/MainCalendarFilters.vue'
import { useMainCalendarFilters } from '@/composables/useCalendarRouteState'
import { useMainCalendarAllOrganizations } from '@/composables/useMainCalendarAllOrganizations'

const { t } = useI18n()

const view = useLsRef<'list' | 'widgets' | 'calendar' | 'dashboard'>('main-screen-view', 'list')
const showCalendarFilters = ref(false)
const calendarFilters = useMainCalendarFilters()
const allOrganizations = useMainCalendarAllOrganizations()

const baseScreenStore = useBaseScreenStore()
const collaborationStore = useCollaborationStore()

useRefreshOnResume(() => {
  baseScreenStore.fetchAllState()
  baseScreenStore.fetchAllAvailableLists()
  collaborationStore.fetchAllCollaborationUsers()
})
</script>
