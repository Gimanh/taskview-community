import { computed, toValue, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGoalsStore } from '@/stores/goals.store'
import { useOrganizationStore } from '@/stores/organization.store'
import { useInbox } from '@/composables/useInbox'
import { useRecentProjects } from '@/composables/useRecentProjects'
import { projectColor } from '@/helpers/color'
import type { Project } from '@/components/features/projects/types'
import type { ProjectOption, ProjectOptionGroupLabel, ProjectOptionItems, ProjectOptionsArgs } from './useProjectOptions.types'

/** Active projects as select options: the own Inbox first, the rest by recent use. */
export function useProjectOptions(args: ProjectOptionsArgs = {}) {
  const { t } = useI18n()
  const goalsStore = useGoalsStore()
  const { isOwnInbox } = useInbox()
  const { sortByRecent } = useRecentProjects()

  function toOption(project: Project): ProjectOption {
    const inbox = !!isOwnInbox(project)
    return {
      value: project.id,
      label: inbox ? t('projects.inbox') : project.name,
      color: inbox ? null : projectColor(project),
      inbox,
      organizationId: project.organizationId ?? null,
    }
  }

  return computed<ProjectOption[]>(() => {
    const source = toValue(args.allOrganizations) ? [...goalsStore.anyGoalMap.values()] : goalsStore.goals
    const active = source.filter((project) => !project.archive && (!args.filter || args.filter(project)))
    return [
      ...active.filter((project) => isOwnInbox(project)),
      ...sortByRecent(active.filter((project) => !isOwnInbox(project))),
    ].map(toOption)
  })
}

/**
 * The options for a select menu. Projects of several organizations are grouped under the organization's name:
 * the open organization first, the others by name. Within a group the order of the options is kept.
 */
export function useGroupedProjectOptions(options: Ref<ProjectOption[]>) {
  const orgStore = useOrganizationStore()

  return computed<ProjectOptionItems>(() => {
    const byOrganization = new Map<number | null, ProjectOption[]>()
    for (const option of options.value) {
      byOrganization.set(option.organizationId, [...(byOrganization.get(option.organizationId) ?? []), option])
    }
    if (byOrganization.size < 2) return [options.value]

    const nameOf = (id: number | null) => orgStore.organizations.find((org) => org.id === id)?.name ?? ''
    const currentId = orgStore.currentOrg?.id ?? null
    const ids = [...byOrganization.keys()].sort((a, b) => {
      if (a === currentId) return -1
      if (b === currentId) return 1
      return nameOf(a).localeCompare(nameOf(b))
    })

    return ids.map((id) => {
      const heading: ProjectOptionGroupLabel = { type: 'label', label: nameOf(id) }
      return [heading, ...(byOrganization.get(id) ?? [])]
    })
  })
}
