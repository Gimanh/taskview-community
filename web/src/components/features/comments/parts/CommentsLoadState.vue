<template>
  <div class="flex items-center justify-center py-6">
    <UIcon
      v-if="!failed"
      name="i-lucide-loader-2"
      class="size-5 animate-spin text-muted"
    />
    <div
      v-else
      class="flex items-center gap-2"
    >
      <p class="text-sm text-error">
        {{ t('comments.errors.loadFailed') }}
      </p>
      <UButton
        :label="t('comments.retry')"
        icon="i-lucide-rotate-cw"
        color="neutral"
        variant="soft"
        size="xs"
        data-testid="comments-retry"
        @click="emit('retry')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{
  failed: boolean
}>()

const emit = defineEmits<{
  retry: []
}>()

const { t } = useI18n()
</script>
