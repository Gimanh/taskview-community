<template>
  <UModal
    v-model:open="open"
    :fullscreen="isMobile"
    :title="title"
    data-testid="calendar-feed-confirm-modal"
  >
    <template #body>
      <p class="text-sm">
        {{ description }}
      </p>
    </template>
    <template #footer>
      <div class="w-full flex flex-col-reverse gap-2 lg:flex-row lg:justify-end">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="ghost"
          size="xl"
          class="min-h-11 justify-center"
          data-testid="calendar-feed-cancel"
          @click="open = false"
        />
        <UButton
          :label="actionLabel"
          color="error"
          variant="soft"
          size="xl"
          class="min-h-11 justify-center"
          :loading="loading"
          data-testid="calendar-feed-confirm"
          @click="emit('confirm')"
        />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useTaskView } from '@/composables/useTaskView'

defineProps<{
  title: string
  description: string
  actionLabel: string
  loading: boolean
}>()

const emit = defineEmits<{
  confirm: []
}>()

const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()
const { isMobile } = useTaskView()
</script>
