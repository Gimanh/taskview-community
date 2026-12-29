import type { Page } from '@playwright/test'

export type SeedProvider = 'github' | 'gitlab' | 'gitea'

export type SeedIntegrationArgs = {
  provider: SeedProvider
  goalId: number
  repo: string
  secret?: string
  sendComments?: boolean
  defaultOn?: boolean
  visibility?: 'public' | 'internal' | 'private' | null
  authType?: 'oauth' | 'github_app'
  commentEvents?: 'subscribed' | 'missing' | 'failed' | null
  isActive?: boolean
}

export type SeedMappingArgs = {
  integrationId: number
  taskId: number
  issueNumber: number
}

export type SeedImportedArgs = {
  taskId: number
  provider: SeedProvider
  providerCommentId: string
  body: string
  login: string
  url?: string | null
  avatarUrl?: string | null
  truncated?: boolean
  createdAt?: string
  parentId?: number | null
  deleted?: boolean
}

export type SeedSentArgs = {
  taskId: number
  integrationId: number
  authorId: number
  provider: SeedProvider
  status: 'pending' | 'posted' | 'failed' | 'deleted_remote'
  body?: string
  error?: string | null
  url?: string | null
  providerCommentId?: string | null
  queuedMinutesAgo?: number
}

export type CommentSyncStateArgs = {
  integrationId: number
  state: 'running' | 'done' | 'partial' | 'failed' | null
}

export type OpenTaskArgs = {
  page: Page
  goalId: number
  taskId: number
}

export type LinkedTaskArgs = {
  page: Page
  provider: SeedProvider
  sendComments?: boolean
  defaultOn?: boolean
  visibility?: 'public' | 'internal' | 'private' | null
  secret?: string
}

export type LinkedTask = {
  goalId: number
  taskId: number
  integrationId: number
  repo: string
}

export type StubExternalArgs = {
  page: Page
  taskId: number
  body: Record<string, unknown> | null
}

export type SignInArgs = {
  page: Page
  login: string
  password: string
}

export type RouteCounter = {
  count: number
  bodies: unknown[]
}
