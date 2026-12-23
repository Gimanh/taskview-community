<template>
  <UPageCard
    variant="soft"
    class="w-full rounded-3xl"
    data-testid="calendar-feed-on"
  >
    <div class="flex flex-col gap-4 min-w-0">
      <div>
        <h2 class="text-lg font-semibold">
          {{ t('calendarFeed.linkLabel') }}
        </h2>
        <p class="text-sm text-muted">
          {{ t('calendarFeed.description') }}
        </p>
      </div>

      <CalendarFeedLinkBox :url="feed.url" />

      <p
        class="text-xs text-muted"
        data-testid="calendar-feed-last-checked"
      >
        {{ lastChecked }}
      </p>

      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-shield-alert"
        :description="t('calendarFeed.secretWarning')"
      />

      <UAlert
        v-if="privateHost"
        color="info"
        variant="subtle"
        icon="i-lucide-wifi-off"
        :description="t('calendarFeed.privateHostWarning')"
        data-testid="calendar-feed-private-warning"
      />

      <p class="text-xs text-muted">
        {{ t('calendarFeed.turnedOffBy') }}
      </p>

      <CalendarFeedActions />
    </div>
  </UPageCard>
</template>

<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CalendarFeedState } from 'taskview-api'
import { isPrivateFeedHost } from '../calendarFeed.helpers'
import { useCalendarFeedLastChecked } from '../composables/useCalendarFeedLastChecked'
import CalendarFeedLinkBox from './CalendarFeedLinkBox.vue'
import CalendarFeedActions from './CalendarFeedActions.vue'

const props = defineProps<{
  feed: CalendarFeedState
}>()

const { t } = useI18n()

const lastChecked = useCalendarFeedLastChecked(toRef(() => props.feed.lastAccessedAt))
const privateHost = computed(() => props.feed.url !== null && isPrivateFeedHost(props.feed.url))
</script>
