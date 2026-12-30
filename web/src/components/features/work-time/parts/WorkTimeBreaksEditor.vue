<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between">
      <span class="text-sm font-medium">{{ t('workTime.breaks') }}</span>
      <UButton
        :label="t('workTime.addBreak')"
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="xs"
        :disabled="breaks.length >= 20"
        data-testid="work-time-add-break"
        @click="add"
      />
    </div>
    <div
      v-for="item in breaks"
      :key="item.key"
      class="flex items-center gap-2"
      data-testid="work-time-break"
    >
      <UInputTime
        :model-value="toTime(item.start)"
        :hour-cycle="24"
        class="flex-1"
        :ui="{ base: 'rounded-xl' }"
        :aria-label="t('workTime.breakStart')"
        @update:model-value="(value) => update({ key: item.key, field: 'start', value })"
      />
      <span class="text-muted">–</span>
      <UInputTime
        :model-value="toTime(item.end)"
        :hour-cycle="24"
        class="flex-1"
        :ui="{ base: 'rounded-xl' }"
        :aria-label="t('workTime.breakEnd')"
        @update:model-value="(value) => update({ key: item.key, field: 'end', value })"
      />
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('workTime.removeBreak')"
        @click="remove(item.key)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Time } from '@internationalized/date'
import type { WorkTimeBreakDraft, WorkTimeBreakUpdate } from '../workTime.types'

const breaks = defineModel<WorkTimeBreakDraft[]>({ required: true })
const { t } = useI18n()

const toTime = (value: string) => {
  if (!value) return undefined
  const [hours, minutes] = value.split(':').map(Number)
  return new Time(hours, minutes)
}

const isClock = (value: unknown): value is { hour: number; minute: number } =>
  typeof value === 'object' && value !== null && 'hour' in value && 'minute' in value

const update = (args: WorkTimeBreakUpdate) => {
  const value = isClock(args.value) ? `${String(args.value.hour).padStart(2, '0')}:${String(args.value.minute).padStart(2, '0')}` : ''
  breaks.value = breaks.value.map((item) => (item.key === args.key ? { ...item, [args.field]: value } : item))
}

const add = () => {
  const key = breaks.value.reduce((max, item) => Math.max(max, item.key), -1) + 1
  breaks.value = [...breaks.value, { key, start: '12:00', end: '12:30', startedAt: null, endedAt: null }]
}

const remove = (key: number) => {
  breaks.value = breaks.value.filter((item) => item.key !== key)
}
</script>
