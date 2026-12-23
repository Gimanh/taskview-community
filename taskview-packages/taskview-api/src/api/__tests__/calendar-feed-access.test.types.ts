import type { TvApi } from '@/tv'
import type { FeedGoal, FeedPersonalOrg, FeedUser } from './calendar-feed-test-helpers.types'

export type AccessOrg = {
  id: number
  slug: string
}

/**
 * A: the feed owner (scope "visible"). O: owner of organization X, where A is a member and a
 * collaborator on G (custom role, roleId) and G2 (editor). A also has a project in the personal workspace.
 */
export type AccessWorld = {
  a: FeedUser
  aOrg: FeedPersonalOrg
  url: string
  o: FeedUser
  x: AccessOrg
  g: FeedGoal
  gRoleId: number
  gCollabId: number
  gTask: number
  g2: FeedGoal
  g2Task: number
  personal: FeedGoal
  personalTask: number
}

export type AccessOrgArgs = {
  owner: FeedUser
  members: string[]
}

export type AccessOrgCleanup = {
  api: TvApi
  id: number
}

export type AccessToggleArgs = {
  world: AccessWorld
  permission: string
  /** true when the permission must be on afterwards */
  on: boolean
}
