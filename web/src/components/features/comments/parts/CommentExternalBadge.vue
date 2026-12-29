<template>
  <UButton
    v-if="external.url"
    :href="external.url"
    target="_blank"
    rel="noopener noreferrer"
    :icon="meta.icon"
    trailing-icon="i-lucide-external-link"
    :label="meta.label"
    color="neutral"
    variant="soft"
    size="xs"
    class="self-center max-lg:min-h-8"
    :aria-label="openLabel"
    :title="openLabel"
    data-testid="comment-external-badge"
  />
  <UBadge
    v-else
    :icon="meta.icon"
    :label="meta.label"
    color="neutral"
    variant="soft"
    size="sm"
    class="self-center"
    data-testid="comment-external-badge"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvCommentExternal } from 'taskview-api'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'

const props = defineProps<{
  external: TvCommentExternal
}>()

const { t } = useI18n()

const meta = computed(() => INTEGRATION_PROVIDERS[props.external.provider])
const openLabel = computed(() => t('comments.external.openOriginal', { provider: meta.value.label }))
</script>
