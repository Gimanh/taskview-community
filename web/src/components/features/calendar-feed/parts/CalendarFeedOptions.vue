<template>
  <UPageCard
    variant="soft"
    class="w-full rounded-3xl"
  >
    <div class="flex flex-col gap-4 min-w-0">
      <h2 class="text-lg font-semibold">
        {{ t('calendarFeed.settingsTitle') }}
      </h2>

      <URadioGroup
        v-model="scope"
        :legend="t('calendarFeed.include')"
        :items="scopeItems"
        variant="card"
        size="lg"
        :disabled="locked"
        :ui="{ fieldset: 'gap-2', legend: 'mb-2 text-sm font-medium', item: 'w-full min-h-11' }"
        @update:model-value="save({ scope: $event })"
      >
        <template #label="{ item }">
          <span :data-testid="`calendar-feed-scope-${item.value}`">{{ item.label }}</span>
        </template>
      </URadioGroup>

      <USwitch
        v-model="includeCompleted"
        :label="t('calendarFeed.showCompleted')"
        size="lg"
        :loading="saving === 'includeCompleted'"
        :disabled="locked"
        class="min-h-11 items-center"
        data-testid="calendar-feed-completed"
        @update:model-value="save({ includeCompleted: $event })"
      />

      <div class="flex flex-col gap-1 text-xs text-muted">
        <p>{{ t('calendarFeed.settingsHint') }}</p>
        <p>{{ t('calendarFeed.windowHint') }}</p>
      </div>
    </div>
  </UPageCard>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CalendarFeedScope, CalendarFeedState } from 'taskview-api'
import { useCalendarFeedStore } from '@/stores/calendar-feed.store'
import { useCalendarFeedActions } from '../composables/useCalendarFeedActions'
import type { CalendarFeedOption, CalendarFeedOptionsChange, CalendarFeedScopeItem } from '../calendarFeed.types'

const props = defineProps<{
  feed: CalendarFeedState
}>()

const { t } = useI18n()
const store = useCalendarFeedStore()
const { update } = useCalendarFeedActions()

const scope = ref<CalendarFeedScope>(props.feed.scope)
const includeCompleted = ref(props.feed.includeCompleted)
const saving = ref<CalendarFeedOption | null>(null)
const locked = computed(() => saving.value !== null || store.pending !== null)

watch(() => props.feed, (feed) => {
  if (saving.value) return
  scope.value = feed.scope
  includeCompleted.value = feed.includeCompleted
})

const scopeItems = computed<CalendarFeedScopeItem[]>(() => [
  { value: 'assigned', label: t('calendarFeed.includeMine'), description: t('calendarFeed.includeMineHint') },
  { value: 'visible', label: t('calendarFeed.includeAll'), description: t('calendarFeed.includeAllHint') },
])

async function save(change: CalendarFeedOptionsChange) {
  if (locked.value) return
  const option: CalendarFeedOption = 'scope' in change ? 'scope' : 'includeCompleted'
  saving.value = option
  await update(change)
  saving.value = null
  scope.value = props.feed.scope
  includeCompleted.value = props.feed.includeCompleted
}
</script>
