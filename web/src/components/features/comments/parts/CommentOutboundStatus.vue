<template>
  <div
    class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
    :class="view.tone"
    data-testid="comment-outbound-status"
    :data-status="outbound.status"
  >
    <UIcon
      :name="view.icon"
      class="size-3.5 shrink-0"
      :class="{ 'animate-spin': outbound.status === 'sending' }"
    />
    <UButton
      v-if="outbound.status === 'posted' && outbound.url"
      :href="outbound.url"
      target="_blank"
      rel="noopener noreferrer"
      variant="link"
      color="neutral"
      size="xs"
      trailing-icon="i-lucide-external-link"
      class="p-0 text-xs text-muted hover:text-default"
      data-testid="comment-outbound-link"
    >
      {{ view.text }}
    </UButton>
    <span v-else>{{ view.text }}</span>
    <span
      v-if="errorText"
      class="text-dimmed"
      data-testid="comment-outbound-error"
    >{{ errorText }}</span>
    <UButton
      v-if="canRetry"
      :label="t('comments.outbound.retry')"
      :loading="retrying"
      icon="i-lucide-rotate-cw"
      color="neutral"
      variant="soft"
      size="xs"
      class="max-lg:min-h-8"
      data-testid="comment-outbound-retry"
      @click="retry"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment, TvCommentOutbound, TvCommentOutboundError } from 'taskview-api'
import { useCommentsExternalStore } from '@/stores/commentsExternal.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'

const props = defineProps<{
  comment: TvComment
  outbound: TvCommentOutbound
  own: boolean
}>()

const { t } = useI18n()
const toast = useToast()
const externalStore = useCommentsExternalStore()
const { canAddComments, canPostCommentsExternal } = useGoalPermissions()

const retrying = ref(false)

const view = computed(() => {
  const provider = INTEGRATION_PROVIDERS[props.outbound.provider].label
  switch (props.outbound.status) {
  case 'sending':
    return { icon: 'i-lucide-loader-circle', tone: 'text-dimmed', text: t('comments.outbound.sending', { provider }) }
  case 'posted':
    return { icon: INTEGRATION_PROVIDERS[props.outbound.provider].icon, tone: 'text-muted', text: t('comments.outbound.posted', { provider }) }
  case 'failed':
    return { icon: 'i-lucide-circle-alert', tone: 'text-error', text: t('comments.outbound.failed', { provider }) }
  default:
    return { icon: 'i-lucide-circle-off', tone: 'text-dimmed', text: t('comments.outbound.deletedRemote', { provider }) }
  }
})

const OUTBOUND_ERRORS: ReadonlySet<TvCommentOutboundError> = new Set([
  'no_access',
  'rate_limited',
  'not_found',
  'too_long',
  'sending_off',
  'not_linked',
  'provider_error',
  'stalled',
])

const errorText = computed(() => {
  const { status, error, provider } = props.outbound
  if (status !== 'failed' || !error || !OUTBOUND_ERRORS.has(error)) return null
  return t(`comments.outbound.errors.${error}`, { provider: INTEGRATION_PROVIDERS[provider].label })
})

const canRetry = computed(
  () => props.outbound.status === 'failed' && props.own && canAddComments.value && canPostCommentsExternal.value,
)

async function retry() {
  retrying.value = true
  const done = await externalStore.retryExternal(props.comment)
  retrying.value = false
  if (!done) toast.add({ title: t('comments.errors.retryFailed'), color: 'error' })
}
</script>
