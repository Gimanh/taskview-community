<template>
  <UModal
    v-model:open="open"
    :fullscreen="isMobile"
    :ui="{ content: isMobile ? 'flex flex-col' : 'max-w-lg' }"
  >
    <template #content>
      <UCard :ui="{ root: 'flex flex-col flex-1 min-h-0', body: 'flex-1 min-h-0 overflow-y-auto' }">
        <template #header>
          <div class="flex items-center justify-between">
            <h3 class="font-semibold">
              {{ session ? t('workTime.editEntry') : t('workTime.addEntry') }}
            </h3>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              :aria-label="t('workTime.cancel')"
              @click="open = false"
            />
          </div>
        </template>
        <WorkTimeSessionForm
          v-if="open"
          :session="session"
          :day="day"
          :saving="saving"
          @submit="submit"
          @submit-running="submitRunning"
          @cancel="open = false"
        />
      </UCard>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { WorkTimeSession } from 'taskview-api'
import { useTaskView } from '@/composables/useTaskView'
import { useWorkTimeFeedback } from '@/composables/useWorkTimeFeedback'
import { useWorkTimeStore } from '@/stores/work-time.store'
import WorkTimeSessionForm from './WorkTimeSessionForm.vue'
import type { WorkTimeRunningPayload, WorkTimeSessionPayload } from '../workTime.types'

const props = defineProps<{ session: WorkTimeSession | null; day: string }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()
const { isMobile } = useTaskView()
const { report } = useWorkTimeFeedback()
const store = useWorkTimeStore()
const saving = ref(false)

const finish = (ok: boolean) => {
  saving.value = false
  if (ok) open.value = false
}

const submit = async (payload: WorkTimeSessionPayload) => {
  saving.value = true
  finish(report(await store.saveSession({ sessionId: props.session?.id ?? null, payload })))
}

const submitRunning = async (payload: WorkTimeRunningPayload) => {
  if (!props.session) return
  saving.value = true
  finish(report(await store.saveRunning({ sessionId: props.session.id, payload })))
}
</script>
