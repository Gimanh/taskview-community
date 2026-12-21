<template>
  <UPageCard
    variant="soft"
    class="w-full rounded-3xl"
  >
    <div class="flex flex-col gap-4 min-w-0">
      <h2 class="text-lg font-semibold">
        {{ t('calendarFeed.addTitle') }}
      </h2>

      <UTabs
        :items="tabs"
        :default-value="tabs[0].value"
        class="w-full"
        :ui="{ list: 'rounded-2xl', trigger: 'rounded-xl min-h-11', indicator: 'rounded-xl' }"
      >
        <template #content="{ item }">
          <div
            class="flex flex-col gap-3 pt-3 text-sm"
            :data-testid="`calendar-feed-instructions-${item.value}`"
          >
            <ol
              v-if="item.steps.length"
              class="flex list-decimal flex-col gap-1 ps-5"
            >
              <li
                v-for="step in item.steps"
                :key="step"
              >
                {{ step }}
              </li>
            </ol>
            <p
              v-for="text in item.texts"
              :key="text"
            >
              {{ text }}
            </p>
            <p
              v-if="item.note"
              class="text-xs text-muted"
            >
              {{ item.note }}
            </p>
            <UButton
              v-if="item.action"
              :label="item.action.label"
              icon="i-lucide-external-link"
              color="neutral"
              variant="outline"
              size="xl"
              class="min-h-11 w-full justify-center lg:w-fit"
              :data-testid="`calendar-feed-open-${item.value}`"
              @click="item.action.open()"
            />
          </div>
        </template>
      </UTabs>
    </div>
  </UPageCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import { CALENDAR_FEED_PROVIDER_URLS, webcalUrl } from '../calendarFeed.helpers'
import type { CalendarFeedPlatform } from '../calendarFeed.helpers.types'
import type { CalendarFeedInstructionTab } from '../calendarFeed.types'

const props = defineProps<{
  url: string | null
}>()

const { t } = useI18n()

const nativePlatform = Capacitor.getPlatform()
const platform: CalendarFeedPlatform = nativePlatform === 'ios' || nativePlatform === 'android' ? nativePlatform : 'web'

async function openExternal(url: string) {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

function openWebcal(url: string) {
  window.open(webcalUrl(url), '_self')
}

const tabs = computed<CalendarFeedInstructionTab[]>(() => {
  const feedUrl = props.url
  const google: CalendarFeedInstructionTab = {
    value: 'google',
    label: t('calendarFeed.google.title'),
    steps: [1, 2, 3, 4].map((n) => t(`calendarFeed.google.step${n}`)),
    texts: [],
    note: t('calendarFeed.google.note'),
    action: { label: t('calendarFeed.google.open'), open: () => openExternal(CALENDAR_FEED_PROVIDER_URLS.google) },
  }
  const apple: CalendarFeedInstructionTab = {
    value: 'apple',
    label: t('calendarFeed.apple.title'),
    steps: [],
    texts: platform === 'android'
      ? [t('calendarFeed.apple.stepsMac')]
      : [t('calendarFeed.apple.stepsIphone'), t('calendarFeed.apple.stepsMac')],
    action: platform !== 'android' && feedUrl
      ? { label: t('calendarFeed.apple.open'), open: () => openWebcal(feedUrl) }
      : undefined,
  }
  const outlook: CalendarFeedInstructionTab = {
    value: 'outlook',
    label: t('calendarFeed.outlook.title'),
    steps: [1, 2, 3].map((n) => t(`calendarFeed.outlook.step${n}`)),
    texts: [],
    note: t('calendarFeed.outlook.note'),
    action: { label: t('calendarFeed.outlook.open'), open: () => openExternal(CALENDAR_FEED_PROVIDER_URLS.outlook) },
  }
  return platform === 'ios' ? [apple, google, outlook] : [google, apple, outlook]
})
</script>
