<template>
  <div>
    <UDashboardSearch
      v-model:search-term="searchTerm"
      v-model:open="isOpen"
      :loading="loading"
      :groups="groups"
      :placeholder="t('admin.search')"
      :color-mode="false"
      :fuse="{ resultLimit: 20 }"
      :fullscreen="isMobile"
      :ui="{
        group: 'p-4',
        item: 'p-0',
      }"
    >
      <template #item="{ item: task }">
        <SearchAllTaskItem :task="(task as BaseScreenSearchTask)" />
      </template>

      <template #footer>
        <div class="px-4 py-2">
          <UCheckbox
            v-model="includeCompleted"
            :label="t('admin.searchIncludeCompleted')"
            data-testid="search-include-completed"
          />
        </div>
      </template>

      <template #empty>
        <div
          v-if="searchTerm && !loading"
          class="flex flex-col items-center justify-center p-4 gap-2"
        >
          <p class="text-muted text-sm">
            {{ t('tasks.noTasks') }}
          </p>
          <UButton
            :label="`${t('msg.addTask')} (${searchTerm})`"
            icon="i-lucide-plus"
            variant="soft"
            @click="openAddTaskDialog"
          />
        </div>
        <div
          v-else-if="!searchTerm"
          class="flex items-center justify-center p-4"
        >
          <p class="text-muted text-sm">
            {{ t('admin.search') }}
          </p>
        </div>
      </template>
    </UDashboardSearch>

    <MainScreenAddTaskDialog
      v-model="addTaskDialogModel"
      :title="t('msg.addTaskToUpcoming')"
      :task-name="searchTerm"
      upcoming-task
      @added="taskAdded"
      @close="closeAddTaskDialog"
    />
  </div>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { refDebounced } from '@vueuse/core'
import { useLsRef } from '@/composables/useLsRef'
import MainScreenAddTaskDialog from './MainScreenAddTaskDialog.vue'
import SearchAllTaskItem from './SearchAllTaskItem.vue'
import { useBaseScreenStore } from '@/stores/base-screen.store'
import type { BaseScreenSearchTask } from '@/types/base-screen.types'
import { useTaskView } from '@/composables/useTaskView'

const { t } = useI18n()
const { isMobile } = useTaskView()
const searchTerm = ref('')
const searchTermDebounced = refDebounced(searchTerm, 300)
const loading = ref(false)
const isOpen = ref(false)
const baseScreenStore = useBaseScreenStore()
const tasks = ref<BaseScreenSearchTask[]>([])
const includeCompleted = useLsRef('taskview:search:includeCompleted', true)
const addTaskDialogModel = ref(false)

watch([searchTermDebounced, includeCompleted], async ([term, completed]) => {
  if (!term) {
    tasks.value = []
    return
  }

  loading.value = true
  try {
    const result = await baseScreenStore.searchTaskRequest({ description: term, includeCompleted: completed })
    tasks.value = result
  }
  finally {
    loading.value = false
  }
})

const groups = computed(() => {
  if (!tasks.value.length) return []

  return [{
    id: 'tasks',
    label: t('tasks.allTasks'),
    items: tasks.value,
    ignoreFilter: true,
  }]
})

function openAddTaskDialog() {
  isOpen.value = false
  addTaskDialogModel.value = true
}

function taskAdded() {
  addTaskDialogModel.value = false
  searchTerm.value = ''
}

function closeAddTaskDialog() {
  addTaskDialogModel.value = false
}
</script>
