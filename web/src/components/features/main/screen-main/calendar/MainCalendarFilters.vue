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
import { useI18n } from 'vue-i18n'
import { useMainCalendarFilters } from '@/composables/useCalendarRouteState'
import { useProjectOptions } from '@/composables/useProjectOptions'
import ProjectMarkerIcon from '@/components/features/projects/parts/ProjectMarkerIcon.vue'

const { t } = useI18n()
const { projects, hideWeekends, isFiltered, reset } = useMainCalendarFilters()
const projectItems = useProjectOptions()
</script>
