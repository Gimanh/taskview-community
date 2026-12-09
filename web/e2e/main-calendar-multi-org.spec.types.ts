import type { Page } from '@playwright/test'

export type MultiOrgE2eOrganization = {
  id: number
  name: string
  slug: string
  ownerId: number
  isPersonal: number
}

export type MultiOrgE2eAccount = {
  token: string
  userId: number
  email: string
  personal: MultiOrgE2eOrganization
}

export type MultiOrgE2eCredentials = {
  login: string
  password: string
}

export type MultiOrgE2eRequestArgs = {
  token: string
  method: 'get' | 'post' | 'patch' | 'delete'
  path: string
  data?: unknown
}

export type MultiOrgE2eProjectArgs = {
  token: string
  name: string
  organizationId: number
}

export type MultiOrgE2eTaskArgs = {
  token: string
  goalId: number
  description: string
  startDate?: string
  startTime?: string
  endDate?: string
  endTime?: string
}

export type MultiOrgE2eTask = {
  id: number
  goalId: number
  complete: boolean
  startDate: string | null
  startTime: string | null
  endDate: string | null
  endTime: string | null
}

export type MultiOrgE2ePermission = {
  id: number
  name: string
}

export type MultiOrgE2eMember = {
  id: number
  email: string
}

export type MultiOrgE2eOpenArgs = {
  page: Page
  slug: string
  view?: 'list' | 'week' | 'hours'
}

export type MultiOrgE2eToggleArgs = {
  page: Page
  all: boolean
}

export type MultiOrgE2eSwitchArgs = {
  page: Page
  from: string
  to: string
}

export type MultiOrgE2eDragArgs = {
  page: Page
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export type MultiOrgE2eMoveArgs = {
  page: Page
  taskId: number
}

export type MultiOrgE2eMoveResult = {
  taskId: number
  goalId: number
}
