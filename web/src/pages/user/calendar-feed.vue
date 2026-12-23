<template>
  <UDashboardPanel id="calendar-feed">
    <template #header>
      <UDashboardNavbar :title="t('calendarFeed.title')">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <CalendarFeedSettings />
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import CalendarFeedSettings from '@/components/features/calendar-feed/CalendarFeedSettings.vue'

const { t } = useI18n()
</script>
