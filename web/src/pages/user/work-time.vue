<template>
  <UDashboardPanel id="work-time">
    <template #header>
      <UDashboardNavbar :title="t('workTime.title')">
        <template #right>
          <UTabs
            v-if="store.enabled"
            v-model="view"
            :items="views"
            size="sm"
            :content="false"
            :ui="{ list: 'rounded-2xl', trigger: 'rounded-xl data-[state=active]:text-primary', indicator: 'rounded-xl bg-primary/10' }"
            data-testid="work-time-view"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <WorkTimeOff v-if="status && !status.enabled" />
      <template v-else-if="status">
        <WorkTimeDayView v-if="view === 'day'" />
        <WorkTimeMonthView
          v-else
          @open-day="openDay"
        />
      </template>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useOrganizationStore } from '@/stores/organization.store'
import { useWorkTimeStore } from '@/stores/work-time.store'
import WorkTimeOff from '@/components/features/work-time/WorkTimeOff.vue'
import WorkTimeDayView from '@/components/features/work-time/WorkTimeDayView.vue'
import WorkTimeMonthView from '@/components/features/work-time/WorkTimeMonthView.vue'
import type { WorkTimeView } from '@/components/features/work-time/workTime.types'

const { t } = useI18n()
const store = useWorkTimeStore()
const { status } = storeToRefs(store)
const { currentOrg } = storeToRefs(useOrganizationStore())
const view = ref<WorkTimeView>('day')

store.resetToToday()

const views = computed(() => [
  { label: t('workTime.day'), value: 'day' },
  { label: t('workTime.month'), value: 'month' },
])

watch(
  () => currentOrg.value?.id,
  (organizationId) => {
    if (organizationId) store.loadStatus(organizationId)
  },
  { immediate: true },
)

const openDay = (day: string) => {
  store.loadDay(day)
  view.value = 'day'
}
</script>
