<template>
  <p
    v-if="view"
    class="flex items-start gap-1.5 text-xs"
    :class="view.tone"
    data-testid="integration-comment-sync-status"
    :data-state="sync?.state"
  >
    <UIcon
      :name="view.icon"
      class="size-3.5 shrink-0 mt-px"
      :class="{ 'animate-spin': sync?.state === 'running' }"
    />
    <span>{{ view.text }}</span>
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IntegrationItem } from 'taskview-api'
import { useCommentSyncReason } from '@/composables/useCommentSyncReason'

const props = defineProps<{
  integration: IntegrationItem
}>()

const { t } = useI18n()
const { reasonText } = useCommentSyncReason()

const sync = computed(() => props.integration.commentSync)

const view = computed(() => {
  if (!sync.value) return null
  const { state, issuesDone, issuesTotal, imported, updated, deleted, reason } = sync.value
  const reasonLine = reasonText({ reason, provider: props.integration.provider })
  switch (state) {
  case 'running':
    return { icon: 'i-lucide-loader-circle', tone: 'text-muted', text: t('integrations.commentSyncRunning', { done: issuesDone, total: issuesTotal }) }
  case 'done':
    return { icon: 'i-lucide-check', tone: 'text-muted', text: t('integrations.commentSyncDone', { imported, updated, deleted }) }
  case 'partial':
    return { icon: 'i-lucide-circle-alert', tone: 'text-warning', text: t('integrations.commentSyncPartial', { reason: reasonLine }) }
  case 'failed':
    return { icon: 'i-lucide-circle-x', tone: 'text-error', text: reason ? t('integrations.commentSyncFailedReason', { reason: reasonLine }) : t('integrations.commentSyncFailed') }
  default:
    return null
  }
})
</script>
