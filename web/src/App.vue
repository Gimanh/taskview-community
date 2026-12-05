<template>
  <UApp>
    <RateLimitBanner />
    <RouterView />
  </UApp>
</template>

<script setup lang="ts">
import { RouterView } from 'vue-router'
import { useThemeColorsSync } from '@/composables/useThemeColors'
import RateLimitBanner from '@/components/RateLimitBanner.vue'

useThemeColorsSync()
</script>
