<template>
  <UDropdownMenu
    v-if="store.enabled && status"
    :items="items"
    :content="{ align: 'end' }"
    :ui="{ content: 'rounded-2xl', item: 'items-center before:rounded-xl', itemLeadingIcon: 'size-4' }"
  >
    <UTooltip :text="t(`workTime.state.${status.state}`)">
      <UButton
        :icon="icon"
        :label="status.session ? workTimeHours(workedSeconds) : undefined"
        :color="status.state === 'off' ? 'neutral' : status.state === 'on_break' ? 'warning' : 'primary'"
        :variant="status.state === 'off' ? 'ghost' : 'soft'"
        :loading="store.pendingAction !== null"
        size="xs"
        class="font-mono tabular-nums gap-1.5"
        :ui="{ leadingIcon: 'size-3.5' }"
        data-testid="work-time-clock"
        :aria-label="t('workTime.title')"
      />
    </UTooltip>
  </UDropdownMenu>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useOrganizationStore } from '@/stores/organization.store'
import { useWorkTimeStore } from '@/stores/work-time.store'
import { workTimeHours } from '@/helpers/workTime'
import { useWorkTimeFeedback } from '@/composables/useWorkTimeFeedback'
import type { WorkTimeClockAction } from './workTime.types'

const { t } = useI18n()
const store = useWorkTimeStore()
const { status } = storeToRefs(store)
const { currentOrg } = storeToRefs(useOrganizationStore())
const { report } = useWorkTimeFeedback()
const now = useNow({ interval: 30_000 })

watch(
  () => currentOrg.value?.id,
  (organizationId) => {
    if (organizationId) store.loadStatus(organizationId)
  },
  { immediate: true },
)

const icon = computed(() => {
  if (status.value?.state === 'working') return 'i-lucide-briefcase-business'
  if (status.value?.state === 'on_break') return 'i-lucide-coffee'
  return 'i-lucide-log-in'
})

const workedSeconds = computed(() => {
  const session = status.value?.session
  if (!session) return 0
  const current = now.value.getTime()
  const total = (current - new Date(session.startedAt).getTime()) / 1000
  const breaks = session.breaks.reduce((sum, item) => {
    const end = item.endedAt ? new Date(item.endedAt).getTime() : current
    return sum + (end - new Date(item.startedAt).getTime()) / 1000
  }, 0)
  return Math.max(0, total - breaks)
})

const run = async (action: WorkTimeClockAction) => {
  report(await store.runClock(action))
}

const actionsFor = (state: string | undefined): DropdownMenuItem[] => {
  if (state === 'off') return [{ label: t('workTime.clockIn'), icon: 'i-lucide-log-in', onSelect: () => run('clockIn') }]
  const breakItem: DropdownMenuItem =
    state === 'on_break'
      ? { label: t('workTime.endBreak'), icon: 'i-lucide-play', onSelect: () => run('endBreak') }
      : { label: t('workTime.startBreak'), icon: 'i-lucide-coffee', onSelect: () => run('startBreak') }
  return [breakItem, { label: t('workTime.clockOut'), icon: 'i-lucide-log-out', onSelect: () => run('clockOut') }]
}

const items = computed<DropdownMenuItem[][]>(() => [
  actionsFor(status.value?.state),
  [{ label: t('workTime.open'), icon: 'i-lucide-calendar-clock', to: { name: 'work-time' } }],
])
</script>
