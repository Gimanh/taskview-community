<template>
  <div
    v-if="settings"
    class="flex flex-col gap-2.5 border-t border-default pt-3"
    data-testid="integration-comment-settings"
  >
    <USwitch
      :model-value="settings.sendComments"
      :disabled="!canManage"
      :loading="pending === 'sendComments'"
      :label="t('integrations.comments.sendTitle')"
      :description="sendHint"
      :ui="{ label: 'text-sm', description: 'text-xs' }"
      data-testid="integration-comment-settings-send"
      @update:model-value="save({ field: 'sendComments', value: $event })"
    />
    <USwitch
      :model-value="settings.composerDefaultOn"
      :disabled="!canManage || !settings.sendComments"
      :loading="pending === 'composerDefaultOn'"
      :label="t('integrations.comments.defaultOnTitle')"
      :ui="{ label: 'text-sm' }"
      data-testid="integration-comment-settings-default"
      @update:model-value="save({ field: 'composerDefaultOn', value: $event })"
    />
    <p
      v-if="settings.sendComments && integration.repoVisibility !== 'private'"
      class="flex items-start gap-1.5 text-xs text-warning"
      data-testid="integration-comment-settings-public"
    >
      <UIcon
        name="i-lucide-globe"
        class="size-3.5 shrink-0 mt-px"
      />
      <span>{{ t('integrations.comments.publicNote') }}</span>
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IntegrationItem } from 'taskview-api'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type { IntegrationCommentSettingChange, IntegrationCommentSettingField } from '@/components/features/integrations/integrationCommentSettings.types'

const props = defineProps<{
  integration: IntegrationItem
  canManage: boolean
}>()

const { t } = useI18n()
const toast = useToast()
const integrationsStore = useIntegrationsStore()

const pending = ref<IntegrationCommentSettingField | null>(null)

const settings = computed(() => props.integration.commentSettings)
const sendHint = computed(() =>
  props.integration.authType === 'github_app'
    ? t('integrations.comments.sendHintApp')
    : t('integrations.comments.sendHint', { provider: INTEGRATION_PROVIDERS[props.integration.provider].label }),
)

async function save(change: IntegrationCommentSettingChange) {
  if (pending.value || !props.canManage) return
  pending.value = change.field
  const saved = await integrationsStore.updateCommentSettings({ integrationId: props.integration.id, [change.field]: change.value })
  pending.value = null
  if (!saved) toast.add({ title: t('integrations.comments.saveFailed'), color: 'error' })
}
</script>
