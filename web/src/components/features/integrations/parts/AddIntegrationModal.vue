<template>
  <UModal v-model:open="isOpen">
    <template #header>
      <h3 class="text-lg font-semibold">
        {{ t('integrations.addTitle') }}
      </h3>
    </template>
    <template #body>
      <div class="flex flex-col gap-4">
        <p class="text-sm text-muted">
          {{ t('integrations.connectDescription') }}
        </p>
        <div class="flex gap-3">
          <UButton
            v-for="(meta, provider) in INTEGRATION_PROVIDERS"
            :key="provider"
            :label="meta.label"
            :icon="meta.icon"
            size="lg"
            variant="outline"
            class="flex-1 justify-center"
            @click="startOAuth({ provider })"
          />
        </div>
        <div
          v-if="githubAppEnabled"
          class="flex flex-col gap-2"
        >
          <USeparator />
          <UButton
            :label="GITHUB_APP_LABEL"
            :icon="INTEGRATION_PROVIDERS.github.icon"
            size="lg"
            variant="outline"
            class="justify-center"
            data-testid="integrations-add-github-app"
            @click="startOAuth({ provider: 'github', authType: 'github_app' })"
          />
          <p class="text-xs text-muted">
            {{ t('integrations.githubAppHint') }}
          </p>
        </div>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { useTaskViewMainUrl } from '@/composables/useTaskViewMainUrl'
import $api from '@/helpers/axios'
import { GITHUB_APP_LABEL, INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type { IntegrationOAuthStartArgs } from '@/components/features/integrations/integrationProviders.types'

const props = defineProps<{
  projectId: number
}>()

const isOpen = defineModel<boolean>('open', { default: false })
const { t } = useI18n()
const integrationsStore = useIntegrationsStore()
const { githubAppEnabled } = storeToRefs(integrationsStore)

watch(isOpen, (open) => {
  if (open) integrationsStore.fetchConfig()
}, { immediate: true })

function startOAuth(args: IntegrationOAuthStartArgs) {
  const baseUrl = useTaskViewMainUrl()
  const token = $api.defaults.headers.common['Authorization']?.toString().replace('Bearer ', '') || ''
  const params = new URLSearchParams({ projectId: String(props.projectId), token })
  if (args.authType) params.set('authType', args.authType)
  window.location.href = `${baseUrl}/module/integrations/oauth/${args.provider}?${params.toString()}`
}
</script>
