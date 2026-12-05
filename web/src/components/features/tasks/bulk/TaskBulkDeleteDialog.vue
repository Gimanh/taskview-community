<template>
  <UModal
    v-model:open="open"
    :title="t('tasks.bulk.deleteTitle')"
    :description="t('tasks.bulk.deleteDescription', { count })"
    :fullscreen="isMobile"
    :ui="{ footer: 'justify-end' }"
  >
    <template #footer>
      <UButton
        :label="t('common.cancel')"
        color="neutral"
        variant="soft"
        @click="open = false"
      />
      <UButton
        :label="t('common.delete')"
        color="error"
        variant="soft"
        data-testid="task-bulk-delete-confirm"
        @click="confirm"
      />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useTaskView } from '@/composables/useTaskView'

const open = defineModel<boolean>('open', { default: false })
defineProps<{ count: number }>()
const emit = defineEmits<{ confirm: [] }>()

const { t } = useI18n()
const { isMobile } = useTaskView()

function confirm() {
  open.value = false
  emit('confirm')
}
</script>
