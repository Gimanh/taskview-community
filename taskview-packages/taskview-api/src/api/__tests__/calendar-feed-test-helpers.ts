import axios, { type AxiosResponse } from 'axios'
import { createHash, randomBytes } from 'crypto'
import ICAL from 'ical.js'
import { expect } from 'vitest'
import type { TvApi } from '@/tv'
import type { CalendarFeedState } from '@/api/calendar-feed.types'
import { API_URL } from './init-api'
import { createSessionUser } from './auth-test-helpers'
import { clientFor } from './start-test-helpers'
import type {
  FeedAssignArgs,
  FeedBlockArgs,
  FeedCreateTaskArgs,
  FeedDbRow,
  FeedDbRowArgs,
  FeedEnableArgs,
  FeedEndpoint,
  FeedEventLookupArgs,
  FeedGoal,
  FeedGoalArgs,
  FeedIcsArgs,
  FeedManageArgs,
  FeedOAuthArgs,
  FeedOAuthCleanupArgs,
  FeedOAuthToken,
  FeedParsed,
  FeedParsedEvent,
  FeedPermissionArgs,
  FeedPersonalOrg,
  FeedShareArgs,
  FeedShared,
  FeedUpdateArgs,
  FeedUser,
  FeedUserArgs,
  FeedWaitArgs,
} from './calendar-feed-test-helpers.types'

export const FEED_MODULE = '/module/calendar-feed'
export const FEED_STATE_KEYS = ['createdAt', 'enabled', 'includeCompleted', 'lastAccessedAt', 'locale', 'scope', 'url'].sort()
export const FEED_URL_RE = /^https:\/\/api\.public\.example\/module\/calendar-feed\/ics\/tvc_[0-9a-f]{64}\.ics$/
export const FEED_TOKEN_RE = /tvc_[0-9a-f]{64}/
export const APP_URL = 'http://localhost:1401'
export const OAUTH_REDIRECT_URI = 'https://client.cf.test/cb'

export const FEED_ENDPOINTS: FeedEndpoint[] = [
  { name: 'A1', method: 'get', path: '' },
  { name: 'A2', method: 'post', path: '', data: { locale: 'en' } },
  { name: 'A3', method: 'post', path: '/regenerate' },
  { name: 'A4', method: 'patch', path: '', data: { scope: 'visible' } },
  { name: 'A5', method: 'delete', path: '' },
]

export function bearer(token: string): string {
  return `Bearer ${token}`
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export async function manage(args: FeedManageArgs): Promise<AxiosResponse> {
  return axios.request({
    baseURL: API_URL,
    url: `${FEED_MODULE}${args.path ?? ''}`,
    method: args.method,
    data: args.data,
    params: args.params,
    headers: {
      ...(args.authorization !== undefined ? { Authorization: args.authorization } : {}),
      ...(args.headers ?? {}),
    },
    validateStatus: () => true,
  })
}

export function stateOf(res: AxiosResponse): CalendarFeedState {
  expect(res.status, JSON.stringify(res.data)).toBe(200)
  return res.data.response as CalendarFeedState
}

export async function getFeedState(access: string): Promise<CalendarFeedState> {
  return stateOf(await manage({ method: 'get', authorization: bearer(access) }))
}

/** Turns the feed on for the user; the returned url is never null on success */
export async function enableFeed(args: FeedEnableArgs): Promise<CalendarFeedState & { url: string }> {
  const state = stateOf(await manage({
    method: 'post',
    authorization: bearer(args.user.access),
    data: { locale: args.locale ?? 'en' },
  }))
  expect(state.enabled).toBe(true)
  expect(state.url).toMatch(FEED_URL_RE)
  return state as CalendarFeedState & { url: string }
}

export async function updateFeed(args: FeedUpdateArgs): Promise<CalendarFeedState> {
  return stateOf(await manage({ method: 'patch', authorization: bearer(args.access), data: args.data }))
}

export function feedPath(url: string): string {
  return url.startsWith('/') ? url : new URL(url).pathname
}

/** The public feed, fetched raw from the test stack whatever host the URL carries */
export async function fetchIcs(args: FeedIcsArgs): Promise<AxiosResponse<string>> {
  return axios.request<string>({
    url: `${API_URL}${feedPath(args.url)}`,
    method: args.method ?? 'get',
    headers: args.headers,
    responseType: 'text',
    transformResponse: [(data) => data],
    validateStatus: () => true,
  })
}

export async function fetchFeed(url: string): Promise<FeedParsed> {
  const res = await fetchIcs({ url })
  expect(res.status, String(res.data).slice(0, 300)).toBe(200)
  return parseFeed(res.data)
}

export function unfold(body: string): string {
  return body.replace(/\r\n[ \t]/g, '')
}

function propertyName(line: string): string {
  return line.split(/[;:]/)[0].toUpperCase()
}

function propertyValue(line: string): string {
  const colon = line.indexOf(':')
  return colon < 0 ? '' : line.slice(colon + 1)
}

/** Strictly parses the body with ical.js and returns the raw lines per event for exact comparisons */
export function parseFeed(body: string): FeedParsed {
  const calendar = new ICAL.Component(ICAL.parse(body))
  expect(calendar.name).toBe('vcalendar')
  const vevents = calendar.getAllSubcomponents('vevent')

  const lines = unfold(body).split('\r\n').filter((line) => line !== '')
  const calendarPropertyNames: string[] = []
  const calendarProps: Record<string, string> = {}
  const rawEvents: string[][] = []
  let current: string[] | null = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = []
      continue
    }
    if (line === 'END:VEVENT') {
      rawEvents.push(current ?? [])
      current = null
      continue
    }
    if (current) {
      current.push(line)
      continue
    }
    if (line === 'BEGIN:VCALENDAR' || line === 'END:VCALENDAR') continue
    calendarPropertyNames.push(propertyName(line))
    calendarProps[propertyName(line)] = propertyValue(line)
  }
  expect(rawEvents.length).toBe(vevents.length)

  const events: FeedParsedEvent[] = vevents.map((vevent, index) => {
    const raw = rawEvents[index]
    const find = (name: string) => raw.find((line) => propertyName(line) === name) ?? null
    const text = (name: string) => {
      const value = vevent.getFirstPropertyValue(name)
      return value === null ? null : String(value)
    }
    return {
      uid: text('uid') ?? '',
      summary: text('summary') ?? '',
      description: text('description') ?? '',
      url: text('url'),
      dtstart: find('DTSTART') ?? '',
      dtend: find('DTEND') ?? '',
      transp: text('transp'),
      propertyNames: raw.map(propertyName),
    }
  })

  const stamp = lines.find((line) => line.startsWith('DTSTAMP:'))
  const stampDay = stamp ? `${stamp.slice(8, 12)}-${stamp.slice(12, 14)}-${stamp.slice(14, 16)}` : null

  return { calendarPropertyNames, calendarProps, events, lines, stampDay }
}

export function uidOf(taskId: number): string {
  return `task-${taskId}@localhost`
}

export function eventFor(args: FeedEventLookupArgs): FeedParsedEvent | undefined {
  return args.feed.events.find((event) => event.uid === uidOf(args.taskId))
}

export function feedUids(feed: FeedParsed): string[] {
  return feed.events.map((event) => event.uid).sort()
}

export function compact(day: string): string {
  return day.replace(/-/g, '')
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export async function feedUser(args: FeedUserArgs): Promise<FeedUser> {
  const user = await createSessionUser({ ctx: args.ctx, prefix: args.prefix })
  return { ...user, api: clientFor(user.access) }
}

export async function dbFeed(args: FeedDbRowArgs): Promise<FeedDbRow | null> {
  const res = await args.db.query<FeedDbRow>('select * from tv_auth.calendar_feeds where user_id = $1', [args.userId])
  return res.rows[0] ?? null
}

export async function setBlock(args: FeedBlockArgs): Promise<void> {
  await args.db.query('update tv_auth.users set block = $1 where id = $2', [args.block, args.userId])
}

export async function personalOrg(api: TvApi): Promise<FeedPersonalOrg> {
  const orgs = await api.organizations.fetch()
  const personal = orgs.find((org) => Number(org.isPersonal) === 1)
  if (!personal) throw new Error('The user has no personal workspace')
  return { id: personal.id, slug: personal.slug }
}

export async function createGoal(args: FeedGoalArgs): Promise<FeedGoal> {
  const name = `${args.name} ${Date.now()}`
  const goal = await args.api.goals.createGoal({
    name,
    ...(args.organizationId ? { organizationId: args.organizationId } : {}),
  })
  if (!goal) throw new Error(`Failed to create the project ${args.name}`)
  return { id: goal.id, name: goal.name ?? name }
}

export async function createFeedTask(args: FeedCreateTaskArgs): Promise<number> {
  const task = await args.api.tasks.createTask({ goalId: args.goalId, description: args.description })
  if (!task) throw new Error(`Failed to create the task ${args.description}`)
  if (args.patch && Object.keys(args.patch).length > 0) {
    const updated = await args.api.tasks.updateTask({ id: task.id, ...args.patch } as Parameters<TvApi['tasks']['updateTask']>[0])
    if (!updated) throw new Error(`Failed to update the task ${args.description}`)
  }
  return task.id
}

/** Invites each e-mail into the project (a no-op when already there) and makes them the assignees of the task */
export async function assign(args: FeedAssignArgs): Promise<number[]> {
  const ids: number[] = []
  for (const email of args.emails) {
    const collaborator = await args.api.collaboration.inviteUserToGoal({ goalId: args.goalId, email })
    if (!collaborator) throw new Error(`Failed to invite ${email}`)
    ids.push(collaborator.id)
  }
  const result = await args.api.tasks.toggleTasksAssignee({ taskId: args.taskId, userIds: ids })
  expect([...(result?.userIds ?? [])].sort()).toEqual([...ids].sort())
  return ids
}

export async function shareGoal(args: FeedShareArgs): Promise<FeedShared> {
  const collaborator = await args.ownerApi.collaboration.inviteUserToGoal({ goalId: args.goalId, email: args.email })
  if (!collaborator) throw new Error(`Failed to invite ${args.email}`)
  let roleId: number
  if (args.role === 'editor') {
    const roles = await args.ownerApi.collaboration.fetchRolesForGoal(args.goalId)
    const editor = roles?.find((role) => role.name === 'editor')
    if (!editor) throw new Error('The project has no editor role')
    roleId = editor.id
  } else {
    const role = await args.ownerApi.collaboration.createRoleForGoal({ goalId: args.goalId, roleName: `cf role ${Date.now()}` })
    if (!role) throw new Error('Failed to create a role')
    roleId = role.id
    const permissions = await args.ownerApi.collaboration.fetchAllPermissions()
    for (const name of args.role) {
      const permission = permissions?.find((candidate) => candidate.name === name)
      if (!permission) throw new Error(`Permission ${name} is not in the DB`)
      const toggled = await args.ownerApi.collaboration.toggleRolePermission({ roleId, permissionId: permission.id })
      expect(toggled?.add).toBe(true)
    }
  }
  await args.ownerApi.collaboration.toggleUserRoles({ goalId: args.goalId, userId: collaborator.id, roles: [roleId] })
  return { collabId: collaborator.id, roleId }
}

export async function permissionId(args: FeedPermissionArgs): Promise<number> {
  const permissions = await args.api.collaboration.fetchAllPermissions()
  const permission = permissions?.find((candidate) => candidate.name === args.name)
  if (!permission) throw new Error(`Permission ${args.name} is not in the DB`)
  return permission.id
}

/**
 * A tvo_ access token of the user. Dynamic registration is off on the stack, so the client
 * is inserted the way an operator seeds one; the caller deletes it by client_id.
 */
export async function mintOAuthToken(args: FeedOAuthArgs): Promise<FeedOAuthToken> {
  const clientId = `cf-${Date.now()}-${randomBytes(3).toString('hex')}`
  await args.db.query(
    `insert into tv_auth.oauth_clients (client_id, name, redirect_uris, created_via) values ($1, 'cf', $2, 'manual')`,
    [clientId, `{${OAUTH_REDIRECT_URI}}`]
  )
  const verifier = randomBytes(40).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const consent = await axios.post(
    `${API_URL}/module/oauth/consent`,
    {
      client_id: clientId,
      redirect_uri: OAUTH_REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      allowedPermissions: [],
      allowedGoalIds: [],
    },
    { headers: { Authorization: bearer(args.user.access) }, validateStatus: () => true }
  )
  expect(consent.status, JSON.stringify(consent.data)).toBe(200)
  const code = new URL(consent.data.response.redirectUrl).searchParams.get('code')
  const token = await axios.post(
    `${API_URL}/module/oauth/token`,
    {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: OAUTH_REDIRECT_URI,
    },
    { validateStatus: () => true }
  )
  expect(token.status, JSON.stringify(token.data)).toBe(200)
  expect(token.data.access_token).toMatch(/^tvo_/)
  return { accessToken: token.data.access_token, clientId }
}

export async function deleteOAuthClients(args: FeedOAuthCleanupArgs): Promise<void> {
  if (args.clientIds.length === 0) return
  await args.db.query('delete from tv_auth.oauth_clients where client_id = any($1)', [args.clientIds])
}

export async function waitUntil(args: FeedWaitArgs): Promise<boolean> {
  const deadline = Date.now() + (args.timeoutMs ?? 2000)
  while (Date.now() < deadline) {
    if (await args.check()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return args.check()
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
