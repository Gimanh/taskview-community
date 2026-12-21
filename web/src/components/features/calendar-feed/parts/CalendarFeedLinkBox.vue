<template>
  <UAlert
    v-if="url === null"
    color="error"
    variant="subtle"
    icon="i-lucide-link-2-off"
    :description="t('calendarFeed.urlUnavailable')"
    data-testid="calendar-feed-url-unavailable"
  />

  <div
    v-else
    class="flex flex-col gap-3 lg:flex-row lg:items-start"
  >
    <div class="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-14 bg-elevated ps-3">
      <code
        ref="linkText"
        :aria-label="t('calendarFeed.linkLabel')"
        class="block min-w-0 flex-1 select-text py-2 font-mono text-xs break-all"
        data-testid="calendar-feed-link-box"
      >
        {{ revealed ? url : maskFeedUrl(url) }}
      </code>
      <UButton
        :icon="revealed ? 'i-lucide-eye-off' : 'i-lucide-eye'"
        :aria-label="revealed ? t('calendarFeed.hide') : t('calendarFeed.show')"
        :aria-pressed="revealed"
        color="neutral"
        variant="ghost"
        square
        class="size-11 shrink-0 justify-center"
        data-testid="calendar-feed-reveal"
        @click="revealed = !revealed"
      />
    </div>
    <UButton
      :label="t('calendarFeed.copy')"
      :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
      color="primary"
      variant="soft"
      size="xl"
      class="min-h-11 w-full justify-center lg:w-auto"
      data-testid="calendar-feed-copy"
      @click="copyLink"
    />
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useTimeoutFn } from '@vueuse/core'
import { maskFeedUrl } from '../calendarFeed.helpers'

const props = defineProps<{
  url: string | null
}>()

const { t } = useI18n()
const toast = useToast()

const revealed = ref(false)
const copied = ref(false)
const linkText = useTemplateRef<HTMLElement>('linkText')
const copiedReset = useTimeoutFn(() => { copied.value = false }, 2000, { immediate: false })

watch(() => props.url, () => {
  revealed.value = false
  copied.value = false
  copiedReset.stop()
})

function selectLinkText() {
  const element = linkText.value
  const selection = window.getSelection()
  if (!element || !selection) return
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

async function copyLink() {
  if (!props.url) return
  try {
    await navigator.clipboard.writeText(props.url)
    copied.value = true
    copiedReset.start()
    toast.add({ title: t('calendarFeed.copied'), color: 'success' })
  } catch {
    revealed.value = true
    toast.add({ title: t('calendarFeed.copyFailed'), color: 'error' })
    await nextTick()
    selectLinkText()
  }
}
</script>
