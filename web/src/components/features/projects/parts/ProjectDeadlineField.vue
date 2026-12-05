<template>
  <div class="flex items-center gap-2">
    <UPopover v-model:open="open">
      <UButton
        icon="i-lucide-calendar-check"
        :label="label"
        color="neutral"
        variant="soft"
        class="flex-1 justify-start"
        data-testid="project-edit-deadline"
      />
      <template #content>
        <div class="p-2">
          <UCalendar
            v-model="calendarDate"
            :week-starts-on="weekStart"
          />
        </div>
      </template>
    </UPopover>
    <UButton
      v-if="deadline"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      :aria-label="t('projects.deadlineClear')"
      data-testid="project-edit-deadline-clear"
      @click="deadline = null"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { parseDate, type CalendarDate } from '@internationalized/date'
import { useProjectDeadline } from '@/composables/useProjectDeadline'
import { useWeekStart } from '@/composables/useWeekStart'

const deadline = defineModel<string | null>({ required: true })

const { t } = useI18n()
const weekStart = useWeekStart()
const open = ref(false)
const { formatted } = useProjectDeadline(deadline)

const label = computed(() => formatted.value || t('projects.deadlineNotSet'))

const calendarDate = computed<CalendarDate | undefined>({
  get: () => (deadline.value ? parseDate(deadline.value) : undefined),
  set: (value) => {
    deadline.value = value ? value.toString() : null
    open.value = false
  },
})
</script>
