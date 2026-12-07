<template>
  <UCard
    variant="soft"
    :ui="{ body: 'w-full flex items-center justify-between p-4 sm:p-4', root: 'rounded-2xl' }"
  >
    <div class="flex items-center gap-3">
      <UIcon
        :name="providerIcon"
        class="size-6"
      />
      <div>
        <p class="font-medium">
          {{ integration.repoFullName }}
        </p>
        <p class="text-sm text-muted">
          {{ providerLabel }}
        </p>
      </div>
    </div>
    <div
      v-if="canManage"
      class="flex items-center gap-2"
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
        :disabled="!integration.isActive"
        @click="handleSync"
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
  </UCard>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import type { IntegrationItem } from 'taskview-api'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { INTEGRATION_PROVIDERS, integrationLabel } from '@/components/features/integrations/integrationProviders'

const { t } = useI18n()
const integrationsStore = useIntegrationsStore()
const toast = useToast()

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

const canSwitchToApp = computed(() =>
  githubAppEnabled.value && props.integration.provider === 'github' && props.integration.authType === 'oauth',
)

const syncing = ref(false)

const providerIcon = computed(() => INTEGRATION_PROVIDERS[props.integration.provider].icon)

const providerLabel = computed(() => integrationLabel(props.integration))

async function handleSync() {
  syncing.value = true
  try {
    await integrationsStore.syncIntegration(props.integration.id)
    toast.add({
      title: t('integrations.sync'),
      color: 'success',
    })
  } catch {
    toast.add({
      title: t('integrations.syncFailed'),
      color: 'error',
    })
  } finally {
    syncing.value = false
  }
}
</script>
