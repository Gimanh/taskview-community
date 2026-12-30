<template>
  <div class="flex items-center gap-1">
    <UButton
      icon="i-lucide-chevron-left"
      color="neutral"
      variant="ghost"
      size="sm"
      :aria-label="t('workTime.previousDay')"
      @click="shift(-1)"
    />
    <UPopover v-model:open="open">
      <UButton
        :label="label"
        icon="i-lucide-calendar"
        color="neutral"
        variant="soft"
        size="sm"
        data-testid="work-time-day"
      />
      <template #content>
        <div class="p-2">
          <UCalendar
            :model-value="calendarValue"
            :week-starts-on="weekStart"
            @update:model-value="pick"
          />
        </div>
      </template>
    </UPopover>
    <UButton
      icon="i-lucide-chevron-right"
      color="neutral"
      variant="ghost"
      size="sm"
      :aria-label="t('workTime.nextDay')"
      @click="shift(1)"
    />
    <UButton
      v-if="day !== today"
      :label="t('workTime.today')"
      color="neutral"
      variant="link"
      size="sm"
      @click="emit('change', today)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useNow } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { CalendarDate } from '@internationalized/date'
import { useWeekStart } from '@/composables/useWeekStart'
import { workTimeDayOf, workTimeParseDay } from '@/helpers/workTime'

const props = defineProps<{ day: string }>()
const emit = defineEmits<{ change: [day: string] }>()

const { t, locale } = useI18n()
const weekStart = useWeekStart()
const open = ref(false)
const now = useNow({ interval: 60_000 })
const today = computed(() => workTimeDayOf(now.value))

const calendarValue = computed(() => {
  const date = workTimeParseDay(props.day)
  return new CalendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
})

const label = computed(() =>
  workTimeParseDay(props.day).toLocaleDateString(locale.value, { weekday: 'short', day: 'numeric', month: 'long' }),
)

const shift = (delta: number) => {
  const date = workTimeParseDay(props.day)
  date.setDate(date.getDate() + delta)
  emit('change', workTimeDayOf(date))
}

const pick = (value: unknown) => {
  if (!(value instanceof CalendarDate)) return
  open.value = false
  emit('change', workTimeDayOf(new Date(value.year, value.month - 1, value.day)))
}
</script>
