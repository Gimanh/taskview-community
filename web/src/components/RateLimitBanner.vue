<template>
  <div
    v-if="secondsLeft > 0"
    class="fixed top-0 left-0 right-0 z-50 flex items-center justify-center gap-2 px-4 py-2 text-sm text-white bg-warning"
    data-testid="rate-limit-banner"
  >
    <UIcon
      name="i-lucide-hourglass"
      class="size-4 shrink-0"
    />
    <span>{{ t('rateLimit.wait', { seconds: secondsLeft }) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useNow } from '@vueuse/core'
import { useRateLimitStore } from '@/stores/rate-limit.store'

const { t } = useI18n()
const store = useRateLimitStore()
const { blockedUntil } = storeToRefs(store)
const now = useNow({ interval: 500 })

const secondsLeft = computed(() =>
  (blockedUntil.value ? Math.max(0, Math.ceil((blockedUntil.value - now.value.getTime()) / 1000)) : 0))

watch(secondsLeft, (left) => {
  if (left === 0 && blockedUntil.value) store.clear()
})
</script>
