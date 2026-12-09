export type MainCalendarOrgsE2eOrganization = {
  id: number
  name: string
  slug: string
  ownerId: number
  isPersonal: number
}

export type MainCalendarOrgsE2eRequestArgs = {
  method: 'get' | 'post' | 'delete'
  path: string
  data?: unknown
}

export type MainCalendarOrgsE2eProjectArgs = {
  name: string
  organizationId: number
}

export type MainCalendarOrgsE2eTaskArgs = {
  goalId: number
  description: string
}
