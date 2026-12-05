<template>
  <div class="flex flex-col gap-2">
    <UPopover
      v-model:open="open"
      :content="{ align: 'start' }"
      :ui="{ content: 'w-(--reka-popper-anchor-width) rounded-xl' }"
    >
      <UButton
        color="neutral"
        variant="soft"
        size="xl"
        block
        :icon="currentProject && isOwnInbox(currentProject) ? 'i-lucide-inbox' : 'i-lucide-folder'"
        trailing-icon="i-lucide-chevron-down"
        :ui="{ base: 'rounded-xl', trailingIcon: 'ms-auto' }"
        :data-project-color="currentColor ?? undefined"
        data-testid="project-select-trigger"
      >
        <template
          v-if="currentColor"
          #leading
        >
          <UIcon
            name="i-lucide-folder"
            class="size-5 shrink-0"
            :style="{ color: currentColor }"
          />
        </template>
        <span
          class="flex-1 text-left truncate"
          :class="currentProject ? '' : 'text-muted'"
        >
          {{ currentProjectLabel }}
        </span>
      </UButton>

      <template #content>
        <div class="p-1 flex flex-col gap-0.5 max-h-72 overflow-auto">
          <UButton
            v-for="project in activeProjects"
            :key="project.id"
            :label="project.name"
            icon="i-lucide-folder"
            color="neutral"
            :variant="project.id === currentProjectId ? 'soft' : 'ghost'"
            block
            class="justify-start"
            :data-testid="`project-option-${project.name}`"
            @click="selectProject(project)"
          >
            <template
              v-if="projectColor(project)"
              #leading
            >
              <UIcon
                name="i-lucide-folder"
                class="size-5 shrink-0"
                :style="{ color: projectColor(project) ?? undefined }"
              />
            </template>
          </UButton>
          <p
            v-if="!activeProjects.length"
            class="text-sm text-muted px-3 py-2"
          >
            {{ t('projects.empty') }}
          </p>

          <USeparator
            v-if="archivedProjects.length"
            class="my-1"
          />
          <UCollapsible
            v-if="archivedProjects.length"
            v-model:open="archiveOpen"
            class="group"
            :ui="{ content: 'p-0' }"
          >
            <button
              type="button"
              class="flex items-center justify-between w-full px-2 py-1.5 cursor-pointer select-none"
              data-testid="project-archive-toggle"
            >
              <span class="text-xs font-semibold uppercase tracking-wide text-muted">
                {{ t('archive.title') }} · {{ archivedProjects.length }}
              </span>
              <UIcon
                name="i-lucide-chevron-down"
                class="size-4 text-muted transition-transform duration-200 group-data-[state=closed]:-rotate-90"
              />
            </button>
            <template #content>
              <div class="flex flex-col gap-0.5 pt-0.5">
                <UButton
                  v-for="project in archivedProjects"
                  :key="project.id"
                  :label="project.name"
                  icon="i-lucide-archive"
                  color="neutral"
                  :variant="project.id === currentProjectId ? 'soft' : 'ghost'"
                  block
                  class="justify-start"
                  :data-testid="`project-archived-option-${project.name}`"
                  @click="selectProject(project)"
                />
              </div>
            </template>
          </UCollapsible>
        </div>
      </template>
    </UPopover>

    <div
      v-if="currentProject"
      class="flex items-center justify-end gap-2"
    >
      <UButton
        v-if="canEditGoal && !isArchived && !isInbox"
        icon="i-lucide-archive"
        color="neutral"
        variant="soft"
        size="sm"
        :title="t('contextMenu.moveToArchive')"
        :ui="{ base: 'rounded-lg' }"
        data-testid="project-archive-button"
        @click="archive"
      />
      <UButton
        v-if="canEditGoal && isArchived && !isInbox"
        icon="i-lucide-archive-restore"
        color="neutral"
        variant="soft"
        size="sm"
        :title="t('contextMenu.restoreFromArchive')"
        :ui="{ base: 'rounded-lg' }"
        data-testid="project-restore-button"
        @click="restore"
      />
      <UButton
        v-if="canEditGoal && !isInbox"
        icon="i-lucide-pencil"
        color="neutral"
        variant="soft"
        size="sm"
        :ui="{ base: 'rounded-lg' }"
        data-testid="project-edit-button"
        @click="isEditOpen = true"
      />
      <ProjectThemeButton
        v-else
        :project-id="currentProject.id"
      />
      <UButton
        v-if="canDeleteGoal && !isInbox"
        icon="i-lucide-trash-2"
        color="error"
        variant="soft"
        size="sm"
        :ui="{ base: 'rounded-lg' }"
        data-testid="project-delete-button"
        @click="isDeleteOpen = true"
      />
    </div>

    <ProjectEditModal
      v-model:open="isEditOpen"
      :project="currentProject"
      @save="onSave"
    />
    <ProjectDeleteDialog
      v-model:open="isDeleteOpen"
      :project="currentProject"
      @confirm="onDelete"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { useGoalsStore } from '@/stores/goals.store'
import { useGoalPermissionsFor } from '@/composables/useGoalPermissions'
import { useProjectRoute } from '@/composables/useProjectRoute'
import { useInbox } from '@/composables/useInbox'
import { useRecentProjects } from '@/composables/useRecentProjects'
import { projectColor } from '@/helpers/color'
import type { Project, ProjectSaveData } from '@/components/features/projects/types'
import ProjectEditModal from '@/components/features/projects/parts/ProjectEditModal.vue'
import ProjectDeleteDialog from '@/components/features/projects/parts/ProjectDeleteDialog.vue'
import ProjectThemeButton from '@/components/features/projects/parts/ProjectThemeButton.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { projectRoute } = useProjectRoute()
const { isOwnInbox } = useInbox()
const { sortByRecent } = useRecentProjects()
const goalsStore = useGoalsStore()
const { goals } = storeToRefs(goalsStore)

const open = ref(false)
const archiveOpen = ref(false)
const isEditOpen = ref(false)
const isDeleteOpen = ref(false)

const currentProjectId = computed(() => Number(route.params.projectId) || null)
const activeProjects = computed(() => sortByRecent(goals.value.filter(p => p.archive === 0 && !isOwnInbox(p))))
const archivedProjects = computed(() => goals.value.filter(p => p.archive === 1 && !isOwnInbox(p)))
const currentProject = computed<Project | null>(() =>
  currentProjectId.value ? goalsStore.goalMap.get(currentProjectId.value) ?? null : null,
)
const currentColor = computed(() => (currentProject.value && !isOwnInbox(currentProject.value) ? projectColor(currentProject.value) : null))
const isArchived = computed(() => currentProject.value?.archive === 1)
const isInbox = computed(() => currentProject.value?.isInbox === true)
const currentProjectLabel = computed(() =>
  currentProject.value
    ? (isOwnInbox(currentProject.value) ? t('projects.inbox') : currentProject.value.name)
    : t('projects.selectProject'),
)

const { canEditGoal, canDeleteGoal } = useGoalPermissionsFor(currentProject)

function selectProject(project: Project) {
  open.value = false
  router.push(projectRoute(project))
}

async function archive() {
  if (!currentProject.value) return
  await goalsStore.updateGoal({ id: currentProject.value.id, archive: 1 })
}

async function restore() {
  if (!currentProject.value) return
  await goalsStore.updateGoal({ id: currentProject.value.id, archive: 0 })
}

async function onSave(data: ProjectSaveData) {
  if (!currentProject.value) return
  await goalsStore.updateGoal({
    id: currentProject.value.id,
    name: data.name,
    description: data.description,
    estimateUnit: data.estimateUnit,
    color: data.color,
    deadline: data.deadline,
  })
}

async function onDelete() {
  if (!currentProject.value) return
  await goalsStore.deleteGoal(currentProject.value.id)
  router.push({ name: 'user' })
}
</script>
