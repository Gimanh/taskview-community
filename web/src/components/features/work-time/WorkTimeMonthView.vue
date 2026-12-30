<template>
  <div class="flex flex-col gap-4 max-w-3xl w-full mx-auto">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1">
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('workTime.previousMonth')"
          @click="shift(-1)"
        />
        <span
          class="font-medium capitalize min-w-36 text-center"
          data-testid="work-time-month"
        >{{ monthLabel }}</span>
        <UButton
          icon="i-lucide-chevron-right"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('workTime.nextMonth')"
          @click="shift(1)"
        />
      </div>
      <div class="flex items-center gap-3">
        <span
          class="text-sm text-muted"
          data-testid="work-time-month-total"
        >
          {{ t('workTime.monthTotal', { hours: workTimeHours(store.month?.workedSeconds ?? 0) }) }}
        </span>
        <UButton
          :label="t('workTime.exportCsv')"
          icon="i-lucide-download"
          color="neutral"
          variant="soft"
          size="sm"
          :loading="exporting"
          data-testid="work-time-export"
          @click="exportCsv"
        />
      </div>
    </div>

    <UTable
      :data="rows"
      :columns="columns"
      :loading="store.loadingMonth"
      :empty="t('workTime.emptyMonth')"
      class="rounded-2xl bg-elevated/50"
      data-testid="work-time-month-table"
      @select="openRow"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TableColumn, TableRow } from '@nuxt/ui'
import type { WorkTimeMonthDay } from 'taskview-api'
import { useWorkTimeStore } from '@/stores/work-time.store'
import { useWorkTimeFeedback } from '@/composables/useWorkTimeFeedback'
import { workTimeHours, workTimeMonthOf, workTimeParseDay, workTimeShiftMonth } from '@/helpers/workTime'

const emit = defineEmits<{ openDay: [day: string] }>()

const { t, locale } = useI18n()
const store = useWorkTimeStore()
const { report } = useWorkTimeFeedback()
const month = ref(store.month?.month ?? workTimeMonthOf(store.day))
const exporting = ref(false)

onMounted(() => store.loadMonth(month.value))

const monthLabel = computed(() =>
  workTimeParseDay(`${month.value}-01`).toLocaleDateString(locale.value, { month: 'long', year: 'numeric' }),
)

const rows = computed(() => (store.month?.month === month.value ? store.month.days.filter((day) => day.sessionsCount > 0) : []))

const columns = computed<TableColumn<WorkTimeMonthDay>[]>(() => [
  {
    accessorKey: 'day',
    header: t('workTime.date'),
    cell: ({ row }) => workTimeParseDay(row.original.day).toLocaleDateString(locale.value, { weekday: 'short', day: 'numeric', month: 'short' }),
  },
  { accessorKey: 'sessionsCount', header: t('workTime.entries') },
  { accessorKey: 'breakSeconds', header: t('workTime.breaks'), cell: ({ row }) => workTimeHours(row.original.breakSeconds) },
  { accessorKey: 'workedSeconds', header: t('workTime.worked'), cell: ({ row }) => workTimeHours(row.original.workedSeconds) },
])

const openRow = (_event: Event, row: TableRow<WorkTimeMonthDay>) => emit('openDay', row.original.day)

const shift = (delta: number) => {
  month.value = workTimeShiftMonth({ month: month.value, delta })
  store.loadMonth(month.value)
}

const exportCsv = async () => {
  exporting.value = true
  report(await store.exportCsv(month.value))
  exporting.value = false
}
</script>
