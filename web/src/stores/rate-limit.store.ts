import { ref } from 'vue'
import { defineStore } from 'pinia'

export const useRateLimitStore = defineStore('rateLimit', () => {
  const blockedUntil = ref<number | null>(null)

  function note(waitSeconds: number) {
    const until = Date.now() + waitSeconds * 1000
    if (!blockedUntil.value || until > blockedUntil.value) blockedUntil.value = until
  }

  function clear() {
    blockedUntil.value = null
  }

  return { blockedUntil, note, clear }
})
