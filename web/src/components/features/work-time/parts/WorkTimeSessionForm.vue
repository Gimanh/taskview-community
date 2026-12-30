<template>
  <form
    class="flex flex-col gap-4"
    @submit.prevent="onSubmit"
  >
    <UFormField :label="t('workTime.date')">
      <UPopover v-model:open="dateOpen">
        <UButton
          :label="dateLabel"
          icon="i-lucide-calendar"
          color="neutral"
          variant="soft"
          class="w-full"
          :ui="{ base: 'justify-start rounded-xl' }"
          data-testid="work-time-form-date"
        />
        <template #content>
          <div class="p-2">
            <UCalendar
              v-model="date"
              :week-starts-on="weekStart"
              @update:model-value="dateOpen = false"
            />
          </div>
        </template>
      </UPopover>
    </UFormField>

    <div class="grid grid-cols-2 gap-3">
      <UFormField :label="t('workTime.start')">
        <UInputTime
          v-model="start"
          :hour-cycle="24"
          class="w-full"
          :ui="{ base: 'rounded-xl' }"
          data-testid="work-time-form-start"
        />
      </UFormField>
      <UFormField
        v-if="!running"
        :label="t('workTime.end')"
        :hint="overnight ? t('workTime.nextDayHint') : undefined"
      >
        <UInputTime
          v-model="end"
          :hour-cycle="24"
          class="w-full"
          :ui="{ base: 'rounded-xl' }"
          data-testid="work-time-form-end"
        />
      </UFormField>
    </div>

    <WorkTimeBreaksEditor
      v-if="!running"
      v-model="breaks"
    />

    <UFormField :label="t('workTime.note')">
      <UTextarea
        v-model="note"
        :maxlength="500"
        :rows="2"
        autoresize
        variant="soft"
        class="w-full"
        :ui="{ base: 'rounded-xl' }"
        data-testid="work-time-form-note"
      />
    </UFormField>

    <p
      v-if="error"
      class="text-sm text-error"
      data-testid="work-time-form-error"
    >
      {{ error }}
    </p>

    <div class="flex justify-end gap-2">
      <UButton
        :label="t('workTime.cancel')"
        color="neutral"
        variant="soft"
        @click="emit('cancel')"
      />
      <UButton
        type="submit"

        variant="soft"
        :label="t('workTime.save')"
        :loading="saving"
        :disabled="error !== null"
        data-testid="work-time-form-save"
      />
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarDate, Time } from '@internationalized/date'
import type { WorkTimeSession } from 'taskview-api'
import { useWeekStart } from '@/composables/useWeekStart'
import { workTimeClock, workTimeDayOf, workTimeParseDay } from '@/helpers/workTime'
import { useWorkTimeDraft } from '@/composables/useWorkTimeDraft'
import WorkTimeBreaksEditor from './WorkTimeBreaksEditor.vue'
import type { WorkTimeBreakDraft, WorkTimeRunningPayload, WorkTimeSessionPayload } from '../workTime.types'

const props = defineProps<{ session: WorkTimeSession | null; day: string; saving: boolean }>()
const emit = defineEmits<{
  submit: [payload: WorkTimeSessionPayload]
  submitRunning: [payload: WorkTimeRunningPayload]
  cancel: []
}>()

const { t, locale } = useI18n()
const weekStart = useWeekStart()
const dateOpen = ref(false)
const running = props.session !== null && props.session.endedAt === null

const toTime = (iso: string) => {
  const value = new Date(iso)
  return new Time(value.getHours(), value.getMinutes())
}
const initialDay = workTimeParseDay(props.session ? workTimeDayOf(new Date(props.session.startedAt)) : props.day)

const date = shallowRef(new CalendarDate(initialDay.getFullYear(), initialDay.getMonth() + 1, initialDay.getDate()))
const start = shallowRef<Time | undefined>(props.session ? toTime(props.session.startedAt) : new Time(9, 0))
const end = shallowRef<Time | undefined>(props.session?.endedAt ? toTime(props.session.endedAt) : new Time(17, 0))
const note = ref(props.session?.note ?? '')
const breaks = ref<WorkTimeBreakDraft[]>(
  (props.session?.breaks ?? []).map((item, index) => ({
    key: index,
    start: workTimeClock(item.startedAt),
    end: item.endedAt ? workTimeClock(item.endedAt) : '',
    startedAt: item.startedAt,
    endedAt: item.endedAt,
  })),
)

const dateLabel = computed(() =>
  new Date(date.value.year, date.value.month - 1, date.value.day).toLocaleDateString(locale.value, {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }),
)

const draft = useWorkTimeDraft({
  date,
  start,
  end,
  breaks,
  running,
  original: props.session ? { startedAt: props.session.startedAt, endedAt: props.session.endedAt } : null,
})
const overnight = computed(() => draft.overnight.value)
const error = computed(() => (draft.error.value ? t(`workTime.formErrors.${draft.error.value}`) : null))

const onSubmit = () => {
  const built = draft.build()
  if (!built) return
  const cleanNote = note.value.trim() === '' ? null : note.value.trim()
  if (running) emit('submitRunning', { startedAt: built.startedAt, note: cleanNote })
  else emit('submit', { ...built, note: cleanNote })
}
</script>
