<template>
  <UPopover v-model:open="open">
    <UButton
      icon="i-lucide-calendar-check"
      :label="t('tasks.bulk.deadline')"
      color="neutral"
      variant="soft"
      size="sm"
      :disabled="disabled"
      data-testid="task-bulk-deadline"
    />

    <template #content>
      <div class="p-2 flex flex-col gap-2">
        <UCalendar
          v-model="date"
          :week-starts-on="weekStart"
        />
        <UCheckbox
          v-model="withTime"
          size="md"
          :ui="{ root: 'items-center' }"
          :label="t('deadline.selectTime')"
        />
        <UInputTime
          v-if="withTime"
          v-model="time"
          :hour-cycle="24"
        />
        <div class="flex justify-between gap-2">
          <UButton
            icon="i-lucide-x"
            :label="t('tasks.bulk.clearDeadline')"
            color="error"
            variant="soft"
            size="sm"
            data-testid="task-bulk-deadline-clear"
            @click="submit({ endDate: null, endTime: null })"
          />
          <UButton
            :label="t('tasks.bulk.apply')"
            variant="soft"
            size="sm"
            :disabled="!date"
            data-testid="task-bulk-deadline-apply"
            @click="applyDate"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Time, type CalendarDate } from '@internationalized/date'
import { useWeekStart } from '@/composables/useWeekStart'
import { toApiDateTime } from '@/helpers/taskDeadlineApi'
import type { TaskBulkDeadlineValue } from '@/types/task-bulk.types'

defineProps<{ disabled?: boolean }>()

const emit = defineEmits<{ apply: [value: TaskBulkDeadlineValue] }>()

const { t } = useI18n()
const weekStart = useWeekStart()

const open = ref(false)
const date = shallowRef<CalendarDate | undefined>(undefined)
const withTime = ref(false)
const time = shallowRef<Time | undefined>(new Time(18, 0))

watch(open, (isOpen) => {
  if (!isOpen) return
  date.value = undefined
  withTime.value = false
})

function applyDate() {
  if (!date.value) return
  const value = toApiDateTime({ date: date.value, time: withTime.value ? time.value : undefined })
  submit({ endDate: value.date, endTime: value.time })
}

function submit(value: TaskBulkDeadlineValue) {
  open.value = false
  emit('apply', value)
}
</script>
