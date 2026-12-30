<template>
  <UModal
    v-model:open="open"
    :fullscreen="isMobile"
    :ui="{ content: 'max-w-md' }"
  >
    <template #content>
      <UCard>
        <template #header>
          <h3 class="font-semibold">
            {{ t('workTime.deleteTitle') }}
          </h3>
        </template>
        <p class="text-sm text-muted">
          {{ t('workTime.deleteText') }}
        </p>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              :label="t('workTime.cancel')"
              color="neutral"
              variant="soft"
              @click="open = false"
            />
            <UButton
              :label="t('workTime.delete')"
              icon="i-lucide-trash-2"
              color="error"

              variant="soft"
              data-testid="work-time-delete-confirm"
              @click="confirm"
            />
          </div>
        </template>
      </UCard>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useTaskView } from '@/composables/useTaskView'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ confirm: [] }>()

const { t } = useI18n()
const { isMobile } = useTaskView()

const confirm = () => {
  open.value = false
  emit('confirm')
}
</script>
