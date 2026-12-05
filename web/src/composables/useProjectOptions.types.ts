import type { Project } from '@/components/features/projects/types'

export type ProjectOption = {
  value: number
  label: string
  color: string | null
  inbox: boolean
}

export type ProjectOptionsFilter = (project: Project) => boolean
