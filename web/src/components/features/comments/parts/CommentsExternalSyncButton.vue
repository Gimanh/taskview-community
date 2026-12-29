<template>
  <UTooltip :text="tooltip">
    <span class="inline-flex shrink-0">
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="soft"
        size="xs"
        :loading="syncing"
        :disabled="cooldownLeft > 0"
        :aria-label="tooltip"
        class="justify-center max-lg:min-h-8 max-lg:min-w-8 max-lg:-my-1"
        :class="{ 'pointer-events-none': cooldownLeft > 0 }"
        data-testid="comments-external-sync-button"
        @click="sync"
      />
    </span>
  </UTooltip>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIntervalFn } from '@vueuse/core'
import type { TvTaskCommentsExternal, TvTaskCommentsSyncResult } from 'taskview-api'
import { useCommentsExternalStore } from '@/stores/commentsExternal.store'
import { useCommentSyncReason } from '@/composables/useCommentSyncReason'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'

const props = defineProps<{
  taskId: number
  external: TvTaskCommentsExternal
}>()

const { t } = useI18n()
const toast = useToast()
const externalStore = useCommentsExternalStore()
const { reasonText } = useCommentSyncReason()

const cooldownLeft = ref(0)
let lastSucceeded = false

const { pause, resume } = useIntervalFn(
  () => {
    cooldownLeft.value = Math.max(0, cooldownLeft.value - 1)
    if (cooldownLeft.value === 0) pause()
  },
  1000,
  { immediate: false },
)

const provider = computed(() => INTEGRATION_PROVIDERS[props.external.provider].label)
const syncing = computed(() => externalStore.isSyncing(props.taskId))
const tooltip = computed(() =>
  cooldownLeft.value > 0
    ? t('comments.external.syncRetryIn', { seconds: cooldownLeft.value })
    : t('comments.external.syncButton', { provider: provider.value }),
)

function coolDown(seconds: number) {
  cooldownLeft.value = seconds
  resume()
}

function showResult(result: TvTaskCommentsSyncResult) {
  lastSucceeded = result.status === 'done' || result.status === 'partial'
  const counts = t('comments.external.syncResult', { imported: result.imported, updated: result.updated, deleted: result.deleted })
  const reason = reasonText({ reason: result.reason, provider: props.external.provider })
  if (result.status === 'done') {
    toast.add({ title: t('comments.external.syncDone'), description: counts, color: 'success' })
  } else if (result.status === 'partial') {
    toast.add({ title: t('comments.external.syncPartial', { provider: provider.value }), description: `${reason} ${counts}`, color: 'warning' })
  } else if (result.status === 'in_progress') {
    toast.add({ title: t('comments.external.syncInProgress'), color: 'info' })
  } else {
    toast.add({ title: t('comments.external.syncFailed', { provider: provider.value }), description: result.reason ? reason : undefined, color: 'error' })
  }
}

async function sync() {
  if (syncing.value || cooldownLeft.value > 0) return
  const outcome = await externalStore.syncExternal(props.taskId)
  if (outcome.kind === 'result') {
    showResult(outcome.result)
    return
  }
  if (outcome.kind === 'throttled') {
    coolDown(outcome.retryAfterSeconds)
    const title = lastSucceeded
      ? t('comments.external.syncThrottled')
      : t('comments.external.syncRetryIn', { seconds: outcome.retryAfterSeconds })
    toast.add({ title, color: 'warning' })
    return
  }
  lastSucceeded = false
  toast.add({ title: t('comments.external.syncFailed', { provider: provider.value }), color: 'error' })
}
</script>
