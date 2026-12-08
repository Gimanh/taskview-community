<template>
  <UBadge
    v-if="formatted"
    icon="i-lucide-calendar-check"
    :color="overdue ? 'error' : 'neutral'"
    variant="soft"
    size="lg"
    class="rounded-14 px-3 py-2 text-sm gap-2 font-medium"
    :ui="{ leadingIcon: 'size-4' }"
    :label="t(overdue ? 'projects.deadlineOverdue' : 'projects.deadlineUntil', { date: formatted })"
    data-testid="project-deadline"
  />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useProjectDeadline } from '@/composables/useProjectDeadline'

const props = defineProps<{ deadline: string | null | undefined }>()

const { t } = useI18n()
const { formatted, overdue } = useProjectDeadline(() => props.deadline)
</script>
