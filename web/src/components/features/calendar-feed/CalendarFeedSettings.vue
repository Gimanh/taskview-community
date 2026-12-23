<template>
  <div
    class="flex flex-col gap-6 p-1 lg:p-6 w-full max-w-full lg:max-w-2xl m-0 lg:mx-auto pb-24"
    data-testid="calendar-feed-page"
  >
    <UPageCard
      v-if="showLoading"
      variant="soft"
      class="w-full rounded-3xl"
    >
      <div
        class="flex justify-center py-4"
        data-testid="calendar-feed-loading"
      >
        <UIcon
          name="i-lucide-loader-2"
          class="size-5 animate-spin"
        />
      </div>
    </UPageCard>

    <UPageCard
      v-else-if="store.loadError"
      variant="soft"
      class="w-full rounded-3xl"
    >
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :title="t('calendarFeed.loadFailed')"
        :actions="loadErrorActions"
        data-testid="calendar-feed-load-error"
      />
    </UPageCard>

    <CalendarFeedOffState v-else-if="!store.feed?.enabled" />

    <template v-else-if="store.feed">
      <CalendarFeedLinkCard :feed="store.feed" />
      <CalendarFeedOptions :feed="store.feed" />
      <CalendarFeedInstructions :url="store.feed.url" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener, useThrottleFn } from '@vueuse/core'
import type { ButtonProps } from '@nuxt/ui'
import { useCalendarFeedStore } from '@/stores/calendar-feed.store'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { toFeedLocale } from './calendarFeed.helpers'
import CalendarFeedOffState from './parts/CalendarFeedOffState.vue'
import CalendarFeedLinkCard from './parts/CalendarFeedLinkCard.vue'
import CalendarFeedOptions from './parts/CalendarFeedOptions.vue'
import CalendarFeedInstructions from './parts/CalendarFeedInstructions.vue'

const { t, locale } = useI18n()
const store = useCalendarFeedStore()

const showLoading = computed(() => store.loading || (store.feed === null && !store.loadError))

const loadErrorActions = computed<ButtonProps[]>(() => [
  {
    label: t('calendarFeed.retry'),
    icon: 'i-lucide-refresh-cw',
    color: 'neutral',
    variant: 'soft',
    class: 'min-h-11',
    loading: store.loading,
    onClick: () => { store.fetch() },
  },
])

const refresh = useThrottleFn(() => store.fetch(), 1000)

useRefreshOnResume(refresh)
useEventListener(window, 'focus', refresh)

watch(
  [() => store.feed, locale],
  () => store.syncLocale(toFeedLocale(locale.value)),
)

onMounted(() => {
  store.fetch()
})
</script>
