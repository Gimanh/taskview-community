export type WorkTimeSpecUser = {
  id: number
  email: string
  headers: Record<string, string>
}

export type WorkTimeSpecSessionArgs = {
  user: WorkTimeSpecUser
  organizationId: number
  startedAt: string
  endedAt: string
  note?: string | null
  breaks?: { startedAt: string; endedAt: string }[]
}

export type WorkTimeSpecTokenArgs = {
  user: WorkTimeSpecUser
  permissions: string[]
}
