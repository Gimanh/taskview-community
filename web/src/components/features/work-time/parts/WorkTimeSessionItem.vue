<template>
  <div
    class="flex items-start justify-between gap-3 p-3 rounded-2xl bg-elevated/50"
    data-testid="work-time-session"
  >
    <div class="flex flex-col gap-1 min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono tabular-nums font-medium">
          {{ workTimeClock(session.startedAt) }} – {{ session.endedAt ? workTimeClock(session.endedAt) : '…' }}
        </span>
        <UBadge
          v-if="!session.endedAt"
          :label="t('workTime.running')"
          color="primary"
          variant="soft"
          size="sm"
        />
        <UBadge
          v-if="session.source === 'manual'"
          :label="t('workTime.manual')"
          color="neutral"
          variant="soft"
          size="sm"
        />
        <UBadge
          v-if="session.autoStopped"
          :label="t('workTime.autoStopped')"
          color="warning"
          variant="soft"
          size="sm"
        />
      </div>
      <span
        v-if="session.breaks.length > 0"
        class="text-xs text-muted"
      >
        {{ t('workTime.breaksSummary', { count: session.breaks.length, hours: workTimeHours(session.breakSeconds) }) }}
      </span>
      <p
        v-if="session.note"
        class="text-sm text-muted break-words"
      >
        {{ session.note }}
      </p>
    </div>
    <div class="flex items-center gap-1 shrink-0">
      <span class="font-mono tabular-nums text-sm me-1">{{ workTimeHours(session.workedSeconds) }}</span>
      <UButton
        icon="i-lucide-pencil"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('workTime.edit')"
        data-testid="work-time-session-edit"
        @click="emit('edit')"
      />
      <UButton
        icon="i-lucide-trash-2"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('workTime.delete')"
        data-testid="work-time-session-delete"
        @click="emit('delete')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { WorkTimeSession } from 'taskview-api'
import { workTimeClock, workTimeHours } from '@/helpers/workTime'

defineProps<{ session: WorkTimeSession }>()
const emit = defineEmits<{ edit: []; delete: [] }>()

const { t } = useI18n()
</script>
