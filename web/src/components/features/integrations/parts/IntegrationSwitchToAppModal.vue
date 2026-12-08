<template>
  <UModal v-model:open="isOpen">
    <template #header>
      <h3 class="text-lg font-semibold">
        {{ t('integrations.switchToApp') }}
      </h3>
    </template>
    <template #body>
      <div class="flex flex-col gap-3 text-sm">
        <p class="font-medium">
          {{ integration?.repoFullName }}
        </p>
        <p class="text-muted">
          {{ t('integrations.switchToAppDescription') }}
        </p>
        <p class="text-muted">
          {{ t('integrations.switchToAppRequirement') }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="ghost"
          @click="isOpen = false"
        />
        <UButton
          :label="t('integrations.switchToAppConfirm')"
          color="primary"
          variant="soft"
          data-testid="integrations-switch-confirm"
          @click="confirm"
        />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { IntegrationItem } from 'taskview-api'
import { startIntegrationOAuth } from '@/composables/useIntegrationOAuth'

const props = defineProps<{
  integration: IntegrationItem | null
}>()

const isOpen = defineModel<boolean>('open', { default: false })
const { t } = useI18n()

function confirm() {
  if (!props.integration) return
  startIntegrationOAuth({
    provider: 'github',
    authType: 'github_app',
    projectId: props.integration.projectId,
    integrationId: props.integration.id,
  })
}
</script>
