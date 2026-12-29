<template>
  <div
    class="flex flex-col gap-1.5 px-3 py-2 border-t border-default"
    data-testid="comment-outbound"
  >
    <USwitch
      v-model="postExternal"
      size="sm"
      :label="t('comments.outbound.switch', { provider })"
      :ui="{ root: 'items-center', label: 'text-sm font-normal' }"
      data-testid="comment-outbound-switch"
    />
    <p
      class="text-xs text-dimmed break-words"
      data-testid="comment-outbound-postas"
    >
      <I18nT
        keypath="comments.outbound.postAs"
        scope="global"
      >
        <template #name>
          <strong class="font-semibold text-muted">{{ external.sending.postAs }}</strong>
        </template>
      </I18nT>
      ·
      <ULink
        :to="{ name: 'account' }"
        class="text-primary"
        data-testid="comment-outbound-change-name"
      >
        {{ t('comments.outbound.changeName') }}
      </ULink>
    </p>
    <UAlert
      v-if="postExternal && external.sending.repoPublic"
      color="warning"
      variant="subtle"
      icon="i-lucide-globe"
      :title="t('comments.outbound.publicWarning')"
      :ui="{ root: 'p-2 rounded-lg', title: 'text-xs font-normal', icon: 'size-4' }"
      data-testid="comment-outbound-public-warning"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { I18nT, useI18n } from 'vue-i18n'
import type { TvTaskCommentsExternal } from 'taskview-api'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'

const props = defineProps<{
  external: TvTaskCommentsExternal
}>()

const postExternal = defineModel<boolean>({ required: true })

const { t } = useI18n()

const provider = computed(() => INTEGRATION_PROVIDERS[props.external.provider].label)
</script>
