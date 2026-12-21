export type CalendarFeedServerSpecUser = {
  id: number
  email: string
  login: string
  /** Authorization header of the current session */
  headers: Record<string, string>
}

export type CalendarFeedServerSpecFeedRow = {
  token_hash: string | null
  token_encrypted: string | null
  token_created_at: Date | null
}

export type CalendarFeedServerSpecResetArgs = {
  user: CalendarFeedServerSpecUser
  password: string
}

export type CalendarFeedServerSpecTaskArgs = {
  user: CalendarFeedServerSpecUser
  endDate: string
}

export type CalendarFeedServerSpecTask = {
  goalId: number
  taskId: number
}
