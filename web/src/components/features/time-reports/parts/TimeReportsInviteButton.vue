<template>
  <UButton
    v-if="invitableProjects.length"
    icon="i-lucide-user-plus"
    :label="t('timeTracking.reports.invite.button')"
    variant="soft"
    data-testid="time-reports-invite"
    @click="open = true"
  />
  <TimeReportsInviteModal
    v-model:open="open"
    :projects="invitableProjects"
  />
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GoalItem } from 'taskview-api'
import { goalHasPermission } from '@/composables/useGoalPermissions'
import { useProjectOptions } from '@/composables/useProjectOptions'
import TimeReportsInviteModal from './TimeReportsInviteModal.vue'

const props = defineProps<{ projects: GoalItem[] }>()

const { t } = useI18n()
const open = ref(false)

const projectIds = computed(() => new Set(props.projects.map((project) => project.id)))

const invitableProjects = useProjectOptions((project) =>
  projectIds.value.has(project.id) && !project.isInbox && goalHasPermission(project, 'GOAL_CAN_MANAGE_USERS'))
</script>
