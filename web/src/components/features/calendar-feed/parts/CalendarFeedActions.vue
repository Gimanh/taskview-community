<template>
  <div class="flex flex-col gap-2 lg:flex-row lg:flex-wrap">
    <UButton
      :label="t('calendarFeed.regenerate')"
      icon="i-lucide-refresh-cw"
      color="neutral"
      variant="soft"
      size="xl"
      class="min-h-11 justify-center"
      :disabled="store.pending !== null"
      data-testid="calendar-feed-regenerate"
      @click="ask('regenerate')"
    />
    <UButton
      :label="t('calendarFeed.turnOff')"
      icon="i-lucide-power"
      color="error"
      variant="soft"
      size="xl"
      class="min-h-11 justify-center"
      :disabled="store.pending !== null"
      data-testid="calendar-feed-turn-off"
      @click="ask('turnOff')"
    />
  </div>

  <CalendarFeedConfirmModal
    v-model:open="open"
    :title="texts.title"
    :description="texts.description"
    :action-label="texts.action"
    :loading="store.pending === action"
    @confirm="confirm"
  />
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCalendarFeedStore } from '@/stores/calendar-feed.store'
import { useCalendarFeedActions } from '../composables/useCalendarFeedActions'
import type { CalendarFeedDangerAction } from '../calendarFeed.types'
import CalendarFeedConfirmModal from './CalendarFeedConfirmModal.vue'

const { t } = useI18n()
const store = useCalendarFeedStore()
const actions = useCalendarFeedActions()

const open = ref(false)
const action = ref<CalendarFeedDangerAction>('regenerate')

const texts = computed(() => action.value === 'regenerate'
  ? {
    title: t('calendarFeed.regenerateTitle'),
    description: t('calendarFeed.regenerateConfirm'),
    action: t('calendarFeed.regenerateAction'),
  }
  : {
    title: t('calendarFeed.turnOffTitle'),
    description: t('calendarFeed.turnOffConfirm'),
    action: t('calendarFeed.turnOff'),
  })

function ask(next: CalendarFeedDangerAction) {
  action.value = next
  open.value = true
}

async function confirm() {
  if (store.pending) return
  const done = action.value === 'regenerate' ? await actions.regenerate() : await actions.turnOff()
  if (done) open.value = false
}
</script>
