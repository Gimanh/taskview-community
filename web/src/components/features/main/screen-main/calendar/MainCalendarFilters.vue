<template>
  <USelectMenu
    v-model="projects"
    :items="projectItems"
    value-key="value"
    multiple
    size="sm"
    :placeholder="t('calendar.main.allProjects')"
    :search-input="{ placeholder: t('calendar.main.findProject'), autofocus: false }"
    class="w-48 shrink-0"
    data-testid="main-calendar-filter-projects"
  >
    <template #item-leading="{ item }">
      <ProjectMarkerIcon
        :color="item.color"
        :inbox="item.inbox"
      />
    </template>
  </USelectMenu>
  <UCheckbox
    v-if="hasSeveralOrganizations"
    v-model="allOrganizations"
    size="sm"
    :label="t('calendar.main.allOrganizations')"
    :ui="{ root: 'items-center shrink-0', label: 'whitespace-nowrap' }"
    data-testid="main-calendar-all-organizations"
  />
  <UCheckbox
    v-model="hideWeekends"
    size="sm"
    :label="t('filters.hideWeekends')"
    :ui="{ root: 'items-center shrink-0', label: 'whitespace-nowrap' }"
    data-testid="main-calendar-filter-weekends"
  />
  <UButton
    v-if="isFiltered"
    icon="i-lucide-x"
    :label="t('filters.reset')"
    color="neutral"
    variant="ghost"
    size="sm"
    class="shrink-0"
    data-testid="main-calendar-filter-reset"
    @click="reset"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMainCalendarFilters } from '@/composables/useCalendarRouteState'
import { useMainCalendarAllOrganizations } from '@/composables/useMainCalendarAllOrganizations'
import { useGroupedProjectOptions, useProjectOptions } from '@/composables/useProjectOptions'
import { useOrganizationStore } from '@/stores/organization.store'
import ProjectMarkerIcon from '@/components/features/projects/parts/ProjectMarkerIcon.vue'

const { t } = useI18n()
const orgStore = useOrganizationStore()
const { projects, hideWeekends, isFiltered, reset } = useMainCalendarFilters()
const allOrganizations = useMainCalendarAllOrganizations()
const hasSeveralOrganizations = computed(() => orgStore.organizations.length > 1)
const projectItems = useGroupedProjectOptions(useProjectOptions({ allOrganizations }))
</script>
