import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGoalsStore } from '@/stores/goals.store'
import { useInbox } from '@/composables/useInbox'
import { useRecentProjects } from '@/composables/useRecentProjects'
import { projectColor } from '@/helpers/color'
import type { Project } from '@/components/features/projects/types'
import type { ProjectOption, ProjectOptionsFilter } from './useProjectOptions.types'

/** Active projects as select options: the own Inbox first, the rest by recent use. */
export function useProjectOptions(filter?: ProjectOptionsFilter) {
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
    }
  }

  return computed<ProjectOption[]>(() => {
    const active = goalsStore.goals.filter((project) => !project.archive && (!filter || filter(project)))
    return [
      ...active.filter((project) => isOwnInbox(project)),
      ...sortByRecent(active.filter((project) => !isOwnInbox(project))),
    ].map(toOption)
  })
}
