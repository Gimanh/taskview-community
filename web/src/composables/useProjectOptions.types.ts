import type { MaybeRefOrGetter } from 'vue'
import type { Project } from '@/components/features/projects/types'

export type ProjectOption = {
  value: number
  label: string
  color: string | null
  inbox: boolean
  organizationId: number | null
}

export type ProjectOptionsFilter = (project: Project) => boolean

export type ProjectOptionsArgs = {
  filter?: ProjectOptionsFilter
  /** List the projects of every organization loaded, not only of the open one */
  allOrganizations?: MaybeRefOrGetter<boolean>
}

/**
 * The name of an organization heading its projects in a select menu. It carries the fields of an option as
 * optional, so the menu and its slots see one item type
 */
export type ProjectOptionGroupLabel = Partial<Omit<ProjectOption, 'label'>> & {
  type: 'label'
  label: string
}

export type ProjectOptionItem = ProjectOption | ProjectOptionGroupLabel

/** Options as a select menu takes them: a group per organization, a single unnamed group for one organization */
export type ProjectOptionItems = ProjectOptionItem[][]
