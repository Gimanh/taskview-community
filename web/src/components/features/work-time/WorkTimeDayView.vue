<template>
  <div class="flex flex-col gap-4 max-w-3xl w-full mx-auto">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <WorkTimeDayPicker
        :day="store.day"
        @change="store.loadDay"
      />
      <div class="flex items-center gap-3">
        <span
          class="text-sm text-muted"
          data-testid="work-time-day-total"
        >
          {{ t('workTime.dayTotal', { hours: workTimeHours(dayTotal) }) }}
        </span>
        <UButton
          :label="t('workTime.addEntry')"
          icon="i-lucide-plus"
          variant="soft"
          size="sm"
          data-testid="work-time-add"
          @click="openCreate"
        />
      </div>
    </div>

    <div
      v-if="store.loadingDay && store.sessions.length === 0"
      class="flex flex-col gap-2"
    >
      <USkeleton
        v-for="index in 2"
        :key="index"
        class="h-16 w-full rounded-2xl"
      />
    </div>
    <UEmpty
      v-else-if="store.sessions.length === 0"
      icon="i-lucide-clock"
      :title="t('workTime.emptyDay')"
      :description="t('workTime.emptyDayHint')"
      variant="naked"
    />
    <div
      v-else
      class="flex flex-col gap-2"
    >
      <WorkTimeSessionItem
        v-for="session in store.sessions"
        :key="session.id"
        :session="session"
        @edit="openEdit(session)"
        @delete="askDelete(session)"
      />
    </div>

    <WorkTimeSessionModal
      v-model:open="modalOpen"
      :session="editing"
      :day="store.day"
    />
    <WorkTimeDeleteModal
      v-model:open="deleteOpen"
      @confirm="confirmDelete"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { WorkTimeSession } from 'taskview-api'
import { useWorkTimeStore } from '@/stores/work-time.store'
import { useWorkTimeFeedback } from '@/composables/useWorkTimeFeedback'
import { workTimeHours } from '@/helpers/workTime'
import WorkTimeDayPicker from './parts/WorkTimeDayPicker.vue'
import WorkTimeSessionItem from './parts/WorkTimeSessionItem.vue'
import WorkTimeSessionModal from './parts/WorkTimeSessionModal.vue'
import WorkTimeDeleteModal from './parts/WorkTimeDeleteModal.vue'

const { t } = useI18n()
const store = useWorkTimeStore()
const { report } = useWorkTimeFeedback()

const modalOpen = ref(false)
const editing = ref<WorkTimeSession | null>(null)
const deleteOpen = ref(false)
const deleting = ref<WorkTimeSession | null>(null)

const dayTotal = computed(() => store.sessions.reduce((sum, session) => sum + session.workedSeconds, 0))

onMounted(() => store.loadDay(store.day))

const openCreate = () => {
  editing.value = null
  modalOpen.value = true
}

const openEdit = (session: WorkTimeSession) => {
  editing.value = session
  modalOpen.value = true
}

const askDelete = (session: WorkTimeSession) => {
  deleting.value = session
  deleteOpen.value = true
}

const confirmDelete = async () => {
  if (!deleting.value) return
  report(await store.deleteSession(deleting.value.id))
  deleting.value = null
}
</script>
