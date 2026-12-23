<template>
  <UTooltip :text="t('calendarFeed.calendarToolbarHint')">
    <UButton
      icon="i-lucide-calendar-sync"
      color="neutral"
      variant="ghost"
      size="lg"
      square
      :to="{ name: 'calendar-feed' }"
      :aria-label="t('calendarFeed.calendarToolbarHint')"
      data-testid="calendar-feed-toolbar-button"
    />
  </UTooltip>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>
