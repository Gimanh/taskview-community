<template>
  <UModal
    v-model:open="open"
    :title="t('timeTracking.reports.invite.title')"
    :description="t('timeTracking.reports.invite.description')"
    :fullscreen="isMobile"
    :ui="{ footer: 'justify-end' }"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UFormField
          v-if="projects.length > 1"
          :label="t('projects.project')"
        >
          <USelectMenu
            v-model="projectId"
            :items="projects"
            value-key="value"
            :search-input="false"
            size="xl"
            class="w-full"
            data-testid="time-reports-invite-project"
          >
            <template #item-leading="{ item }">
              <ProjectMarkerIcon
                :color="item.color"
                :inbox="item.inbox"
              />
            </template>
          </USelectMenu>
        </UFormField>

        <UFormField :label="t('collaboration.members.email')">
          <UInput
            v-model="email"
            type="email"
            :placeholder="t('collaboration.members.emailPlaceholder')"
            autofocus
            size="xl"
            class="w-full"
            data-testid="time-reports-invite-email"
            @keyup.enter="submit"
          />
        </UFormField>

        <UFormField
          :label="t('timeTracking.reports.invite.roles')"
          :help="t('timeTracking.reports.invite.rolesHelp')"
        >
          <USelectMenu
            v-model="roleIds"
            :items="roleItems"
            value-key="value"
            multiple
            :loading="rolesLoading"
            :disabled="!roleItems.length"
            :placeholder="t('timeTracking.reports.invite.rolesPlaceholder')"
            :search-input="false"
            size="xl"
            class="w-full"
            data-testid="time-reports-invite-roles"
          />
        </UFormField>

        <UAlert
          v-if="!rolesLoading && !roleItems.length && projectId"
          color="neutral"
          variant="soft"
          icon="i-lucide-info"
          :description="t('timeTracking.reports.invite.noRoles')"
          :actions="[{
            label: t('timeTracking.reports.invite.openCollaboration'),
            color: 'neutral',
            variant: 'soft',
            to: { name: 'collaboration', params: { projectId } },
          }]"
        />
      </div>
    </template>

    <template #footer>
      <UButton
        :label="t('common.cancel')"
        color="neutral"
        variant="soft"
        @click="open = false"
      />
      <UButton
        :label="t('collaboration.members.sendInvite')"
        :loading="saving"
        :disabled="!canSubmit"
        variant="soft"
        data-testid="time-reports-invite-submit"
        @click="submit"
      />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { type } from 'arktype'
import { useCollaborationStore } from '@/stores/collaboration.store'
import { useTaskView } from '@/composables/useTaskView'
import { useProjectRoles } from '@/composables/useProjectRoles'
import type { ProjectOption } from '@/composables/useProjectOptions.types'
import ProjectMarkerIcon from '@/components/features/projects/parts/ProjectMarkerIcon.vue'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ projects: ProjectOption[] }>()

const { t } = useI18n()
const toast = useToast()
const collaborationStore = useCollaborationStore()
const { isMobile } = useTaskView()

const emailSchema = type('string.email')

const projectId = ref<number | undefined>(undefined)
const email = ref('')
const roleIds = ref<number[]>([])
const saving = ref(false)

const { roles, loading: rolesLoading } = useProjectRoles(() => (open.value ? projectId.value : null))

const roleItems = computed(() => roles.value.map((role) => ({ label: role.name, value: role.id })))
const project = computed(() => props.projects.find((option) => option.value === projectId.value) ?? null)
const canSubmit = computed(() => !!project.value && !(emailSchema(email.value.trim()) instanceof type.errors))

watch(open, (isOpen) => {
  if (!isOpen) return
  email.value = ''
  roleIds.value = []
  if (!project.value) projectId.value = props.projects[0]?.value
})

watch(projectId, () => {
  roleIds.value = []
})

async function submit() {
  if (!canSubmit.value || !project.value || saving.value) return
  const invited = { email: email.value.trim(), project: project.value.label }
  saving.value = true
  const result = await collaborationStore.inviteUserWithRoles({
    goalId: project.value.value,
    email: invited.email,
    roles: roleIds.value,
  })
  saving.value = false
  if (result === 'failed') {
    toast.add({ title: t('timeTracking.reports.invite.error', invited), color: 'error' })
    return
  }
  toast.add(result === 'invited'
    ? { title: t('timeTracking.reports.invite.success', invited), color: 'success' }
    : { title: t('timeTracking.reports.invite.rolesFailed', invited), color: 'warning' })
  open.value = false
}
</script>
