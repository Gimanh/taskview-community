<template>
  <UButton
    :label="t('comments.toLatest')"
    icon="i-lucide-arrow-down"
    color="neutral"
    variant="soft"
    size="xs"
    class="absolute bottom-2 right-3 bg-elevated shadow-sm"
    data-testid="comments-to-latest"
  />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>
