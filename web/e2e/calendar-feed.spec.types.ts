import type { APIRequestContext, Page } from '@playwright/test'

export type CalendarFeedE2eUser = {
  login: string
  password: string
}

export type CalendarFeedE2eScope = 'assigned' | 'visible'
export type CalendarFeedE2eLocale = 'en' | 'ru' | 'de' | 'es' | 'pt-BR'

export type CalendarFeedE2eState = {
  enabled: boolean
  url: string | null
  scope: CalendarFeedE2eScope
  includeCompleted: boolean
  locale: CalendarFeedE2eLocale
  createdAt: string | null
  lastAccessedAt: string | null
}

export type CalendarFeedE2eOrganization = {
  id: number
  name: string
  slug: string
  ownerId: number
  isPersonal: number
}

/** A signed-in API session of one e2e account, outside the browser */
export type CalendarFeedE2eSession = {
  api: APIRequestContext
  token: string
  personal: CalendarFeedE2eOrganization
}

export type CalendarFeedE2eCallArgs = {
  session: CalendarFeedE2eSession
  method: 'get' | 'post' | 'patch' | 'delete'
  path: string
  data?: unknown
}

export type CalendarFeedE2eCallResult<T> = {
  status: number
  body: T | null
}

export type CalendarFeedE2eSignInArgs = {
  page: Page
  user: CalendarFeedE2eUser
}

export type CalendarFeedE2eOpenArgs = {
  page: Page
  slug: string
}

export type CalendarFeedE2eIcsArgs = {
  api: APIRequestContext
  url: string
}

export type CalendarFeedE2eMockStateArgs = {
  page: Page
  state: CalendarFeedE2eState
}

export type CalendarFeedE2eGate = {
  /** resolves the held requests */
  release: () => void
  /** how many requests the gate held */
  held: () => number
}

export type CalendarFeedE2eGateArgs = {
  page: Page
  method: 'POST' | 'PATCH' | 'DELETE'
  pathname: string
}

export type CalendarFeedE2eLocaleTree = { [key: string]: string | CalendarFeedE2eLocaleTree }
