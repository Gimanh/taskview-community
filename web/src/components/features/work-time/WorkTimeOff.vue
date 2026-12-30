<template>
  <UEmpty
    icon="i-lucide-calendar-clock"
    :title="t('workTime.offTitle')"
    :description="isAdmin ? t('workTime.offAdminHint') : t('workTime.offMemberHint')"
    data-testid="work-time-off"
  />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useOrganizationStore } from '@/stores/organization.store'
import { useOrgPermissions } from '@/composables/useOrgPermissions'

const { t } = useI18n()
const { currentOrg } = storeToRefs(useOrganizationStore())
const { isAdmin } = useOrgPermissions(() => currentOrg.value)
</script>
