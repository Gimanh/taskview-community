<template>
  <UPageCard
    variant="soft"
    class="w-full rounded-3xl"
    data-testid="calendar-feed-off"
  >
    <div class="flex flex-col gap-4">
      <p class="text-sm text-muted">
        {{ t('calendarFeed.description') }}
      </p>

      <div class="flex flex-col items-center gap-4 py-4 text-center">
        <UIcon
          name="i-lucide-calendar-sync"
          class="size-10 text-muted"
        />
        <p class="text-sm text-muted">
          {{ t('calendarFeed.offHint') }}
        </p>
        <UButton
          :label="t('calendarFeed.create')"
          icon="i-lucide-link"
          color="primary"
          size="xl"
          class="min-h-11 w-full justify-center lg:w-auto"
          :loading="creating"
          :disabled="store.pending !== null"
          data-testid="calendar-feed-create"
          @click="create"
        />
      </div>

      <p class="text-xs text-muted">
        {{ t('calendarFeed.turnedOffBy') }}
      </p>
    </div>
  </UPageCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCalendarFeedStore } from '@/stores/calendar-feed.store'
import { useCalendarFeedActions } from '../composables/useCalendarFeedActions'

const { t } = useI18n()
const store = useCalendarFeedStore()
const { create } = useCalendarFeedActions()

const creating = computed(() => store.pending === 'create')
</script>
