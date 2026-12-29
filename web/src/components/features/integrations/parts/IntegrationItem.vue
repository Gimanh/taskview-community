<template>
  <UCard
    variant="soft"
    :ui="{ body: 'w-full flex flex-col gap-3 p-4 sm:p-4', root: 'rounded-2xl' }"
    :data-testid="`integration-item-${integration.id}`"
  >
    <div class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-3 min-w-0">
        <UIcon
          :name="providerIcon"
          class="size-6 shrink-0"
        />
        <div class="min-w-0">
          <p class="font-medium truncate">
            {{ integration.repoFullName }}
          </p>
          <p class="text-sm text-muted">
            {{ providerLabel }}
          </p>
        </div>
      </div>
      <div
        v-if="canManage"
        class="flex items-center gap-2 shrink-0"
      >
        <UTooltip
          v-if="canSwitchToApp"
          :text="t('integrations.switchToApp')"
        >
          <UButton
            icon="i-lucide-shield-check"
            variant="ghost"
            size="xs"
            data-testid="integrations-switch-to-app"
            @click="$emit('switch', integration)"
          />
        </UTooltip>
        <UButton
          icon="i-lucide-refresh-cw"
          variant="ghost"
          size="xs"
          :loading="syncing"
          :disabled="!integration.isActive || syncing || commentSyncRunning"
          :aria-label="t('integrations.sync')"
          data-testid="integration-sync"
          @click="sync"
        />
        <USwitch
          :model-value="integration.isActive"
          @update:model-value="$emit('toggle', integration)"
        />
        <UButton
          icon="i-lucide-trash-2"
          variant="ghost"
          color="error"
          size="xs"
          @click="$emit('remove', integration.id)"
        />
      </div>
    </div>

    <IntegrationCommentEventsNotice :integration="integration" />
    <IntegrationCommentSyncStatus :integration="integration" />
    <IntegrationCommentSettings
      :integration="integration"
      :can-manage="canManage"
    />
  </UCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import type { IntegrationItem } from 'taskview-api'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { useIntegrationSync } from '@/composables/useIntegrationSync'
import { INTEGRATION_PROVIDERS, integrationLabel } from '@/components/features/integrations/integrationProviders'
import IntegrationCommentEventsNotice from './IntegrationCommentEventsNotice.vue'
import IntegrationCommentSyncStatus from './IntegrationCommentSyncStatus.vue'
import IntegrationCommentSettings from './IntegrationCommentSettings.vue'

const { t } = useI18n()
const integrationsStore = useIntegrationsStore()

const props = defineProps<{
  integration: IntegrationItem
  canManage: boolean
}>()

defineEmits<{
  toggle: [item: IntegrationItem]
  remove: [id: number]
  switch: [item: IntegrationItem]
}>()

const { githubAppEnabled } = storeToRefs(integrationsStore)
const { syncing, sync } = useIntegrationSync(() => props.integration)

const canSwitchToApp = computed(() =>
  githubAppEnabled.value && props.integration.provider === 'github' && props.integration.authType === 'oauth',
)

const commentSyncRunning = computed(() => props.integration.commentSync?.state === 'running')

const providerIcon = computed(() => INTEGRATION_PROVIDERS[props.integration.provider].icon)

const providerLabel = computed(() => integrationLabel(props.integration))
</script>
