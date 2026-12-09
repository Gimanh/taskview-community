import type { Page } from '@playwright/test'

export type SingleOrgE2eOrganization = {
  id: number
  name: string
  slug: string
  ownerId: number
  isPersonal: number
}

export type SingleOrgE2eRequestArgs = {
  method: 'get' | 'post' | 'delete'
  path: string
  data?: unknown
}

export type SingleOrgE2eTaskArgs = {
  goalId: number
  description: string
  startDate?: string
  endDate?: string
}

export type SingleOrgE2eTask = {
  id: number
  goalId: number
  complete: boolean
  startDate: string | null
  endDate: string | null
}

export type SingleOrgE2eOpenArgs = {
  page: Page
  view?: 'list' | 'week' | 'hours'
}

export type SingleOrgE2eDragArgs = {
  page: Page
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export type SingleOrgE2eListboxArgs = {
  page: Page
  trigger: string
}
