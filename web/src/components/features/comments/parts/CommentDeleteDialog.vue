<template>
  <UModal
    v-model:open="isOpen"
    :title="t('comments.deleteConfirm')"
    :fullscreen="isMobile"
    :ui="{ footer: 'justify-end!' }"
  >
    <template #body>
      <p class="text-muted">
        {{ t('comments.deleteMessage') }}
      </p>
      <p
        v-if="warning"
        class="mt-2 text-warning"
        data-testid="comment-delete-warning"
      >
        {{ warning }}
      </p>
    </template>

    <template #footer>
      <div class="flex justify-end gap-2">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="soft"
          @click="isOpen = false"
        />
        <UButton
          :label="t('common.delete')"
          color="error"
          variant="soft"
          data-testid="comment-delete-confirm"
          @click="confirm"
        />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useTaskView } from '@/composables/useTaskView'

defineProps<{
  warning?: string | null
}>()

const emit = defineEmits<{
  confirm: []
}>()

const { t } = useI18n()
const { isMobile } = useTaskView()

const isOpen = defineModel<boolean>('open', { required: true })

function confirm() {
  emit('confirm')
  isOpen.value = false
}
</script>
