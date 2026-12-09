<template>
  <USelectMenu
    v-model="picked"
    :items="projectItems"
    value-key="value"
    size="sm"
    :placeholder="t('calendar.main.pickProject')"
    :search-input="{ placeholder: t('calendar.main.findProject'), autofocus: false }"
    class="w-full"
    data-testid="main-calendar-plan-project"
  >
    <template #item-leading="{ item }">
      <ProjectMarkerIcon
        :color="item.color"
        :inbox="item.inbox"
      />
    </template>
  </USelectMenu>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMainCalendarPlanProject } from '@/composables/useCalendarRouteState'
import { useMainCalendarAllOrganizations } from '@/composables/useMainCalendarAllOrganizations'
import { useGroupedProjectOptions, useProjectOptions } from '@/composables/useProjectOptions'
import ProjectMarkerIcon from '@/components/features/projects/parts/ProjectMarkerIcon.vue'

const { t } = useI18n()
const planProject = useMainCalendarPlanProject()
const allOrganizations = useMainCalendarAllOrganizations()
const projectItems = useGroupedProjectOptions(useProjectOptions({ allOrganizations }))

const picked = computed<number | undefined>({
  get: () => planProject.value ?? undefined,
  set: (id) => {
    planProject.value = id ?? null
  },
})
</script>
