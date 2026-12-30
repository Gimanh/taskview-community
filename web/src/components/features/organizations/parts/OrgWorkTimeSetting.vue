<template>
  <div class="flex items-start justify-between gap-4 p-3 rounded-xl border border-default">
    <div class="flex flex-col gap-0.5">
      <span class="text-sm font-medium">{{ t('workTime.settingTitle') }}</span>
      <span class="text-xs text-muted">{{ t('workTime.settingHint') }}</span>
    </div>
    <USwitch
      :model-value="enabled"
      :disabled="!isAdmin || enabled === null"
      :loading="saving"
      data-testid="org-work-time-switch"
      :aria-label="t('workTime.settingTitle')"
      @update:model-value="toggle"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Organization } from 'taskview-api'
import { useOrgPermissions } from '@/composables/useOrgPermissions'
import { useWorkTimeFeedback } from '@/composables/useWorkTimeFeedback'
import { useWorkTimeStore } from '@/stores/work-time.store'

const props = defineProps<{ organization: Organization }>()

const { t } = useI18n()
const store = useWorkTimeStore()
const { report } = useWorkTimeFeedback()
const { isAdmin } = useOrgPermissions(() => props.organization)
const enabled = ref<boolean | null>(null)
const saving = ref(false)
const organizationId = computed(() => props.organization.id)

onMounted(async () => {
  enabled.value = await store.fetchSettings(organizationId.value)
})

const toggle = async (value: boolean) => {
  saving.value = true
  const previous = enabled.value
  enabled.value = value
  if (!report(await store.updateSettings({ organizationId: organizationId.value, enabled: value }))) enabled.value = previous
  saving.value = false
}
</script>
