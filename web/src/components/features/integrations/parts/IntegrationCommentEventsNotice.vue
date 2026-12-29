<template>
  <UAlert
    v-if="notice?.warning"
    color="warning"
    variant="subtle"
    icon="i-lucide-message-square-warning"
    :title="t('integrations.commentEventsMissing')"
    :description="notice.hint"
    :ui="{ root: 'p-3 rounded-xl', title: 'text-sm', description: 'text-sm' }"
    data-testid="integration-comment-events-notice"
  />
  <p
    v-else-if="notice"
    class="flex items-start gap-1.5 text-xs text-muted"
    data-testid="integration-comment-events-notice"
  >
    <UIcon
      name="i-lucide-info"
      class="size-3.5 shrink-0 mt-px"
    />
    <span>{{ notice.hint }}</span>
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IntegrationItem } from 'taskview-api'

const props = defineProps<{
  integration: IntegrationItem
}>()

const { t } = useI18n()

const notice = computed(() => {
  const { authType, commentEvents } = props.integration
  if (authType === 'github_app') {
    if (commentEvents === 'missing' || commentEvents === 'failed') return { warning: true, hint: t('integrations.githubAppCommentsHint') }
    if (commentEvents === null) return { warning: false, hint: t('integrations.githubAppCommentsHint') }
    return null
  }
  if (commentEvents === 'failed') return { warning: true, hint: t('integrations.commentEventsMissingHint') }
  return null
})
</script>
