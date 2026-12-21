import axios, { type AxiosResponse } from 'axios'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { API_URL, initApi } from './init-api'
import { openTestDb } from './test-db'
import { ymd } from './test-helpers'
import { authHeaders } from './auth-test-helpers'
import type { AuthTestContext, SessionUser } from './auth-test-helpers.types'
import {
  APP_URL,
  FEED_TOKEN_RE,
  addDays,
  assign,
  bearer,
  compact,
  createFeedTask,
  createGoal,
  dbFeed,
  deleteOAuthClients,
  enableFeed,
  eventFor,
  feedPath,
  feedUids,
  feedUser,
  fetchFeed,
  fetchIcs,
  manage,
  mintOAuthToken,
  parseFeed,
  personalOrg,
  setBlock,
  stateOf,
  uidOf,
  unfold,
  updateFeed,
} from './calendar-feed-test-helpers'
import type { FeedParsed } from './calendar-feed-test-helpers.types'
import type {
  IcsDateShapeCase,
  IcsInsertTaskArgs,
  IcsLinkArgs,
  IcsOrgCleanup,
  IcsScenario,
  IcsScenarioArgs,
  IcsWellFormedArgs,
  IcsWindowCase,
} from './calendar-feed-ics.test.types'

/**
 * The public .ics route (plan §2.5, §2.6) as a calendar app meets it. Unless a case says otherwise
 * the owner's feed is set to "All tasks of projects I can see", so every dated task of the user's
 * projects lands in it. Cases that compare whole sets of events use a user of their own.
 */
const ctx = {} as AuthTestContext
const oauthClients: string[] = []
const orgsToDelete: IcsOrgCleanup[] = []
const T = 60_000

const VEVENT_PROPERTIES = ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'URL', 'TRANSP']
const FAILURE_HEADERS_EXCLUDED = ['date']

beforeAll(async () => {
  const init = await initApi()
  ctx.ownerApi = init.$tvApi
  ctx.db = await openTestDb()
  const org = await ctx.ownerApi.organizations.create({ name: `Calendar feed ics org ${Date.now()}` })
  ctx.orgId = org.id
})

afterAll(async () => {
  for (const org of orgsToDelete) await org.api.organizations.delete(org.id).catch(() => {})
  await deleteOAuthClients({ db: ctx.db, clientIds: oauthClients })
  await ctx.ownerApi.organizations.delete(ctx.orgId).catch(() => {})
  await ctx.db.end()
})

async function scenario(args: IcsScenarioArgs = {}): Promise<IcsScenario> {
  const user = await feedUser({ ctx, prefix: args.prefix ?? 'cfi' })
  const org = await personalOrg(user.api)
  const state = await enableFeed({ user, locale: args.locale })
  await updateFeed({
    access: user.access,
    data: { scope: args.scope ?? 'visible', ...(args.includeCompleted !== undefined ? { includeCompleted: args.includeCompleted } : {}) },
  })
  return { user, org, url: state.url }
}

async function insertTask(args: IcsInsertTaskArgs): Promise<number> {
  const res = await ctx.db.query<{ id: number }>(
    `insert into tasks.tasks (goal_id, description, end_date, owner, complete, source_url)
     values ($1, $2, $3::date, $4, $5, $6) returning id`,
    [args.goalId, args.description, args.endDate, args.ownerId, args.complete === undefined ? false : args.complete, args.sourceUrl ?? null]
  )
  return res.rows[0].id
}

async function deleteAccount(user: SessionUser): Promise<void> {
  const sent = await axios.post(`${API_URL}/module/auth/delete/account/code`, {}, authHeaders(user.access))
  expect(sent.status).toBe(200)
  const code = await ctx.db.query<{ code: string }>('select code from tv_auth.account_deletion where user_id = $1', [user.id])
  const deleted = await axios.post(`${API_URL}/module/auth/delete/account`, { code: code.rows[0].code }, authHeaders(user.access))
  expect(deleted.status).toBe(200)
}

function headersWithout(res: AxiosResponse): Record<string, unknown> {
  const all = { ...(res.headers as Record<string, unknown>) }
  for (const name of FAILURE_HEADERS_EXCLUDED) delete all[name]
  return all
}

/** The SUMMARY the writer must make of a stored title: line breaks to a space, controls out, 255 code points */
function expectedSummary(stored: string): string {
  const text = stored.replace(/\r\n|\r|\n/g, ' ').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
  return Array.from(text).slice(0, 255).join('')
}

function rawLines(body: string): string[] {
  return body.split('\r\n').filter((line) => line !== '')
}

function bodyWithoutStamps(body: string): string {
  return unfold(body).split('\r\n').filter((line) => !line.startsWith('DTSTAMP:')).join('\r\n')
}

function link(args: IcsLinkArgs): string {
  return `${APP_URL}/${args.slug}/${args.goalId}/-1401/${args.taskId}`
}

function tokenHex(url: string): string {
  return url.match(FEED_TOKEN_RE)![0].slice(4)
}

describe('the .ics route: headers and failures', () => {
  it('T-96 answers a valid link with a private, non-indexed text/calendar document and no cookie', async () => {
    const { url } = await scenario()

    const res = await fetchIcs({ url })

    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8')
    expect(res.headers['content-disposition']).toBe('inline; filename="taskview.ics"')
    expect(res.headers['cache-control']).toBe('private, no-store')
    expect(res.headers['x-robots-tag']).toBe('noindex')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['referrer-policy']).toBe('no-referrer')
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(res.headers['www-authenticate']).toBeUndefined()
  }, T)

  it('T-97 answers every dead link with the same 404: malformed, unknown, revoked, regenerated, blocked, unconfirmed, deleted', async () => {
    const revoked = await scenario()
    stateOf(await manage({ method: 'delete', authorization: bearer(revoked.user.access) }))
    const regenerated = await scenario()
    stateOf(await manage({ method: 'post', path: '/regenerate', authorization: bearer(regenerated.user.access) }))
    const blocked = await scenario()
    const unconfirmed = await scenario()
    const deleted = await scenario()
    await deleteAccount(deleted.user)

    await setBlock({ db: ctx.db, userId: blocked.user.id, block: 1 })
    const confirmBefore = await ctx.db.query<{ confirm_email_code: string | null }>('select confirm_email_code from tv_auth.users where id = $1', [unconfirmed.user.id])
    await ctx.db.query(`update tv_auth.users set block = 1, confirm_email_code = 'x' where id = $1`, [unconfirmed.user.id])
    try {
      const urls = [
        '/module/calendar-feed/ics/tvc_xyz.ics',
        `/module/calendar-feed/ics/tvc_${'7'.repeat(64)}.ics`,
        revoked.url,
        regenerated.url,
        blocked.url,
        unconfirmed.url,
        deleted.url,
      ]
      const responses = await Promise.all(urls.map((url) => fetchIcs({ url })))

      for (const [index, res] of responses.entries()) {
        expect(res.status, urls[index]).toBe(404)
        expect(res.data, urls[index]).toBe('Not found')
        expect(res.headers['content-type'], urls[index]).toBe('text/plain; charset=utf-8')
        expect(res.headers['cache-control'], urls[index]).toBe('private, no-store')
        expect(res.headers['x-robots-tag'], urls[index]).toBe('noindex')
        expect(res.headers['x-content-type-options'], urls[index]).toBe('nosniff')
        expect(res.headers['referrer-policy'], urls[index]).toBe('no-referrer')
        expect(res.headers['set-cookie'], urls[index]).toBeUndefined()
        expect(res.headers['www-authenticate'], urls[index]).toBeUndefined()
      }
      const reference = headersWithout(responses[0])
      for (const [index, res] of responses.entries()) {
        expect(Object.keys(headersWithout(res)).sort(), urls[index]).toEqual(Object.keys(reference).sort())
        expect(headersWithout(res), urls[index]).toEqual(reference)
      }
    } finally {
      await setBlock({ db: ctx.db, userId: blocked.user.id, block: 0 })
      await ctx.db.query('update tv_auth.users set block = 0, confirm_email_code = $1 where id = $2', [confirmBefore.rows[0].confirm_email_code, unconfirmed.user.id])
    }
  }, T)

  it('T-98 answers malformed paths with 404 and never 500; a trailing slash works like none', async () => {
    const { url } = await scenario()
    const hex = tokenHex(url)
    const base = '/module/calendar-feed/ics/'
    const malformed = [
      `${base}tvc_${hex}`,
      `${base}tvc_${hex}.ICS`,
      `${base}tvc_${hex.toUpperCase().replace(/[0-9]/g, 'A')}.ics`,
      `${base}tvc_${hex.slice(1)}.ics`,
      `${base}tvc_${hex}0.ics`,
      `${base}tvk_${hex}.ics`,
      `${base}tvo_${hex}.ics`,
      `${base}tvc_${hex}%00.ics`,
      `${base}..%2F..%2Fetc%2Fpasswd`,
      `${base}${'a'.repeat(10000)}`,
      `${base}tvc_${hex.slice(0, 32)}%2F${hex.slice(32)}.ics`,
      `${base}tvc_${hex}.ics.ics`,
    ]

    for (const path of malformed) {
      const res = await fetchIcs({ url: path })
      expect(res.status, path.slice(0, 120)).toBe(404)
    }

    const slash = await fetchIcs({ url: `${feedPath(url)}/` })
    expect(slash.status).toBe(200)
    expect(feedUids(parseFeed(slash.data))).toEqual(feedUids(await fetchFeed(url)))
  }, T)

  it('T-99 does not take an API token, an OAuth token or a session token in place of the feed token', async () => {
    const { user } = await scenario()
    const apiToken = await user.api.apiTokens.create({ name: `cf ${Date.now()}`, allowedPermissions: [], allowedGoalIds: [] })
    const oauth = await mintOAuthToken({ db: ctx.db, user })
    oauthClients.push(oauth.clientId)

    for (const token of [apiToken!.token, oauth.accessToken, user.access]) {
      const res = await fetchIcs({ url: `/module/calendar-feed/ics/${token}.ics` })
      expect(res.status, token.slice(0, 4)).toBe(404)
    }
  }, T)

  it('T-100 refuses other methods without a 500 and without changing the feed; HEAD answers like GET with no body', async () => {
    const { user, url } = await scenario()
    const before = JSON.stringify(await dbFeed({ db: ctx.db, userId: user.id }))

    for (const method of ['post', 'put', 'delete'] as const) {
      const res = await fetchIcs({ url, method })
      expect([404, 405], method).toContain(res.status)
    }
    expect(JSON.stringify(await dbFeed({ db: ctx.db, userId: user.id }))).toBe(before)

    const head = await fetchIcs({ url, method: 'head' })
    expect(head.status).toBe(200)
    expect(head.data ?? '').toBe('')
    expect((await fetchIcs({ url })).status).toBe(200)
  }, T)
})

describe('the .ics route: the calendar document', () => {
  it('T-101 is a strict iCalendar document with only the allowed properties and no e-mail', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-101' })
    const taskId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-101 task', patch: { endDate: ymd(2) } })
    await assign({ api: user.api, goalId: goal.id, taskId, emails: [user.email] })

    const res = await fetchIcs({ url })
    const feed = parseFeed(res.data)

    expect(feed.calendarProps['X-WR-CALNAME']).toBe('TaskView')
    expect(feed.calendarProps.NAME).toBe('TaskView')
    expect(feed.calendarProps.METHOD).toBe('PUBLISH')
    expect(feed.lines).not.toContain('BEGIN:VTIMEZONE')
    expect(feed.events.length).toBeGreaterThan(0)
    for (const event of feed.events) {
      for (const name of event.propertyNames) expect(VEVENT_PROPERTIES, name).toContain(name)
      expect(event.uid).toMatch(/^task-\d+@localhost$/)
    }
    expect(eventFor({ feed, taskId })).toBeDefined()
    expect(res.data).not.toContain(user.email)
    expect(res.data).not.toContain('@auth.example')
  }, T)

  it('T-102 is a valid empty calendar for a user with no projects and for one with only undated tasks', async () => {
    const empty = await scenario()
    const undated = await scenario()
    const goal = await createGoal({ api: undated.user.api, name: 'cf T-102' })
    await createFeedTask({ api: undated.user.api, goalId: goal.id, description: 'T-102 undated' })

    for (const { url } of [empty, undated]) {
      const feed = await fetchFeed(url)
      expect(feed.events).toHaveLength(0)
      expect(feed.calendarProps['X-WR-CALNAME']).toBe('TaskView')
    }
  }, T)
})

describe('the .ics route: date shapes', () => {
  it('T-103 turns every stored date shape into the matching all-day or timed event', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-103' })
    const day = ymd(10)
    const cases: IcsDateShapeCase[] = [
      {
        name: 'end date only',
        patch: { endDate: day },
        dtstart: `DTSTART;VALUE=DATE:${compact(day)}`,
        dtend: `DTEND;VALUE=DATE:${compact(addDays(day, 1))}`,
      },
      {
        name: 'start and end dates',
        patch: { startDate: day, endDate: addDays(day, 2) },
        dtstart: `DTSTART;VALUE=DATE:${compact(day)}`,
        dtend: `DTEND;VALUE=DATE:${compact(addDays(day, 3))}`,
      },
      {
        name: 'start and end with times',
        patch: { startDate: day, endDate: addDays(day, 2), startTime: '09:00:00', endTime: '17:30:00' },
        dtstart: `DTSTART:${compact(day)}T090000Z`,
        dtend: `DTEND:${compact(addDays(day, 2))}T173000Z`,
      },
      {
        name: 'a single date with a time',
        patch: { startDate: day, startTime: '18:00:00' },
        dtstart: `DTSTART:${compact(day)}T180000Z`,
        dtend: `DTEND:${compact(day)}T190000Z`,
      },
      {
        name: 'one side timed',
        patch: { startDate: day, endDate: addDays(day, 2), startTime: '09:00:00' },
        dtstart: `DTSTART;VALUE=DATE:${compact(day)}`,
        dtend: `DTEND;VALUE=DATE:${compact(addDays(day, 3))}`,
      },
    ]
    const ids: number[] = []
    for (const shape of cases) {
      ids.push(await createFeedTask({ api: user.api, goalId: goal.id, description: `T-103 ${shape.name}`, patch: shape.patch }))
    }
    const undatedId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-103 undated' })

    const feed = await fetchFeed(url)

    for (const [index, shape] of cases.entries()) {
      const matching = feed.events.filter((event) => event.uid === uidOf(ids[index]))
      expect(matching, shape.name).toHaveLength(1)
      expect(matching[0].dtstart, shape.name).toBe(shape.dtstart)
      expect(matching[0].dtend, shape.name).toBe(shape.dtend)
      expect(matching[0].transp, shape.name).toBe(shape.dtstart.includes('VALUE=DATE') ? 'TRANSPARENT' : null)
    }
    expect(eventFor({ feed, taskId: undatedId })).toBeUndefined()
  }, T)
})

describe('the .ics route: what an event says', () => {
  it('T-104 describes a task with its project, the assignee line and a working link', async () => {
    const { user, org, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-104' })
    const taskId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-104 mine', patch: { endDate: ymd(3) } })
    await assign({ api: user.api, goalId: goal.id, taskId, emails: [user.email] })

    const event = eventFor({ feed: await fetchFeed(url), taskId })!
    const taskLink = link({ slug: encodeURIComponent(org.slug), goalId: goal.id, taskId })

    expect(event.description).toBe(`Project: ${goal.name}\nAssigned to you\nOpen in TaskView: ${taskLink}`)
    expect(event.url).toBe(taskLink)
  }, T)

  it('T-105 never carries the note, tags, comments, source URL, priority, amount or estimate', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-105' })
    const taskId = await createFeedTask({
      api: user.api,
      goalId: goal.id,
      description: 'T-105 secrets',
      patch: {
        endDate: ymd(4),
        note: '<p>SECRET-NOTE-MARKER</p>',
        priorityId: 3,
        amount: '987.65',
        estimateValue: 42,
      },
    })
    const tag = await user.api.tags.createTag({ goalId: goal.id, name: 'SECRET-TAG', color: '#00aa00' })
    await user.api.tags.toggleTag({ tagId: tag!.id, taskId })
    await user.api.comments.create({ taskId, body: '<p>SECRET-COMMENT</p>' })
    await ctx.db.query('update tasks.tasks set source_url = $1 where id = $2', ['https://SOURCE-MARKER.example', taskId])
    const stored = await user.api.tasks.fetchTaskById(taskId)
    expect(stored?.note).toContain('SECRET-NOTE-MARKER')
    expect(stored?.sourceUrl).toContain('SOURCE-MARKER')

    const res = await fetchIcs({ url })
    expect(eventFor({ feed: parseFeed(res.data), taskId })).toBeDefined()

    for (const marker of ['SECRET-', 'SOURCE-MARKER', '987.65']) {
      expect(unfold(res.data), marker).not.toContain(marker)
    }
  }, T)

  it('T-106 counts the other assignees and names nobody', async () => {
    const { user, url } = await scenario()
    const b = await feedUser({ ctx, prefix: 'cfib' })
    const c = await feedUser({ ctx, prefix: 'cfic' })
    const goal = await createGoal({ api: user.api, name: 'cf T-106' })
    const taskId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-106 three', patch: { endDate: ymd(5) } })
    await assign({ api: user.api, goalId: goal.id, taskId, emails: [user.email, b.email, c.email] })

    const res = await fetchIcs({ url })
    const event = eventFor({ feed: parseFeed(res.data), taskId })!

    expect(event.description.split('\n')[1]).toBe('Assigned to you and 2 more')
    for (const email of [user.email, b.email, c.email]) expect(unfold(res.data)).not.toContain(email)
  }, T)

  it('T-107 encodes an organization slug with spaces, slashes and question marks in the link', async () => {
    const { user, url } = await scenario()
    const stamp = Date.now()
    const slug = `cf x/${stamp}?y`
    const org = await user.api.organizations.create({ name: `cf slug ${stamp}`, slug })
    orgsToDelete.push({ api: user.api, id: org.id })
    expect(org.slug).toBe(slug)
    const goal = await createGoal({ api: user.api, name: 'cf T-107', organizationId: org.id })
    const taskId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-107 slug', patch: { endDate: ymd(6) } })

    const event = eventFor({ feed: await fetchFeed(url), taskId })!

    expect(event.url).toBe(link({ slug: `cf%20x%2F${stamp}%3Fy`, goalId: goal.id, taskId }))
    const parsed = new URL(event.url!)
    expect(['http:', 'https:']).toContain(parsed.protocol)
    expect(parsed.pathname).toBe(`/cf%20x%2F${stamp}%3Fy/${goal.id}/-1401/${taskId}`)
    expect(parsed.search).toBe('')
  }, T)
})

describe('the .ics route: edits', () => {
  it('T-108 keeps the UID through a rename and a date change, and drops a deleted task', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-108' })
    const edited = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-108 before', patch: { endDate: ymd(3) } })
    const removed = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-108 removed', patch: { endDate: ymd(3) } })
    const kept = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-108 kept', patch: { endDate: ymd(3) } })
    const before = await fetchFeed(url)
    expect(eventFor({ feed: before, taskId: edited })!.summary).toBe('T-108 before')

    await user.api.tasks.updateTask({ id: edited, description: 'T-108 after' })
    const renamed = eventFor({ feed: await fetchFeed(url), taskId: edited })!
    expect(renamed.summary).toBe('T-108 after')

    await user.api.tasks.updateTask({ id: edited, endDate: ymd(8) })
    const moved = eventFor({ feed: await fetchFeed(url), taskId: edited })!
    expect(moved.dtstart).toBe(`DTSTART;VALUE=DATE:${compact(ymd(8))}`)

    await user.api.tasks.deleteTask(removed)
    const after = await fetchFeed(url)
    expect(eventFor({ feed: after, taskId: removed })).toBeUndefined()
    expect(eventFor({ feed: after, taskId: kept })).toBeDefined()
    expect(feedUids(after)).toEqual(feedUids(before).filter((uid) => uid !== uidOf(removed)))
  }, T)

  it('T-109 keeps the UID when the task moves to another project and points to the new one', async () => {
    const { user, org, url } = await scenario()
    const from = await createGoal({ api: user.api, name: 'cf T-109 from' })
    const to = await createGoal({ api: user.api, name: 'cf T-109 to' })
    const taskId = await createFeedTask({ api: user.api, goalId: from.id, description: 'T-109 moving', patch: { endDate: ymd(3) } })
    expect(eventFor({ feed: await fetchFeed(url), taskId })!.description).toContain(from.name)

    await user.api.tasks.moveToProject({ taskId, targetGoalId: to.id })

    const event = eventFor({ feed: await fetchFeed(url), taskId })!
    expect(event.description.split('\n')[0]).toBe(`Project: ${to.name}`)
    expect(event.url).toBe(link({ slug: encodeURIComponent(org.slug), goalId: to.id, taskId }))
  }, T)

  it('T-110 lists each existing instance of a recurring task as its own event, with no recurrence rule', async () => {
    const { user, url } = await scenario({ includeCompleted: true })
    const goal = await createGoal({ api: user.api, name: 'cf T-110' })
    const first = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-110 daily', patch: { startDate: ymd(2), endDate: ymd(2) } })
    const rule = await user.api.recurrence.create({ taskId: first, rrule: 'FREQ=DAILY', dtstart: ymd(2), timezone: 'UTC' })
    await user.api.tasks.updateTask({ id: first, complete: true })
    let nextId: number | null = null
    const deadline = Date.now() + 10_000
    while (nextId === null && Date.now() < deadline) {
      const details = await user.api.recurrence.getById(rule.id)
      if (details?.openInstance && details.openInstance.id !== first) nextId = details.openInstance.id
      else await new Promise((resolve) => setTimeout(resolve, 300))
    }
    expect(nextId).not.toBeNull()

    const res = await fetchIcs({ url })
    const feed = parseFeed(res.data)

    expect(eventFor({ feed, taskId: first })).toBeDefined()
    expect(eventFor({ feed, taskId: nextId! })).toBeDefined()
    expect(uidOf(first)).not.toBe(uidOf(nextId!))
    const lines = unfold(res.data).split('\r\n')
    for (const name of ['RRULE', 'RDATE', 'EXDATE']) {
      expect(lines.some((line) => line.startsWith(name)), name).toBe(false)
    }
  }, T)
})

describe('the .ics route: scope and completed tasks', () => {
  it('T-111 shows only my tasks in "assigned" and every visible dated task in "visible"', async () => {
    const a = await scenario({ scope: 'assigned' })
    const b = await feedUser({ ctx, prefix: 'cfib' })
    const o = await feedUser({ ctx, prefix: 'cfio' })
    const q = await createGoal({ api: o.api, name: 'cf T-111 Q' })
    for (const member of [a.user, b]) {
      await o.api.collaboration.inviteUserToGoal({ goalId: q.id, email: member.email })
      const roles = await o.api.collaboration.fetchRolesForGoal(q.id)
      const editor = roles!.find((role) => role.name === 'editor')!
      const collaborator = (await o.api.collaboration.fetchUsersForGoal(q.id))!.find((row) => row.email === member.email)!
      await o.api.collaboration.toggleUserRoles({ goalId: q.id, userId: collaborator.id, roles: [editor.id] })
    }
    const q1 = await createFeedTask({ api: o.api, goalId: q.id, description: 'T-111 q1', patch: { endDate: ymd(2) } })
    const q2 = await createFeedTask({ api: o.api, goalId: q.id, description: 'T-111 q2', patch: { endDate: ymd(2) } })
    const q3 = await createFeedTask({ api: o.api, goalId: q.id, description: 'T-111 q3', patch: { endDate: ymd(2) } })
    await assign({ api: o.api, goalId: q.id, taskId: q1, emails: [a.user.email] })
    await assign({ api: o.api, goalId: q.id, taskId: q2, emails: [b.email] })
    const p = await createGoal({ api: a.user.api, name: 'cf T-111 P' })
    const p1 = await createFeedTask({ api: a.user.api, goalId: p.id, description: 'T-111 p1', patch: { endDate: ymd(2) } })

    expect(feedUids(await fetchFeed(a.url))).toEqual([uidOf(q1)])

    await updateFeed({ access: a.user.access, data: { scope: 'visible' } })
    expect(feedUids(await fetchFeed(a.url))).toEqual([q1, q2, q3, p1].map(uidOf).sort())
  }, T)

  it('T-112 hides completed tasks unless asked, and keeps tasks whose status is not set', async () => {
    const { user, url } = await scenario({ includeCompleted: false })
    const goal = await createGoal({ api: user.api, name: 'cf T-112' })
    const done = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-112 done', patch: { endDate: ymd(2) } })
    await user.api.tasks.updateTask({ id: done, complete: true })
    const unset = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-112 unset', patch: { endDate: ymd(2) } })
    await ctx.db.query('update tasks.tasks set complete = null where id = $1', [unset])

    const hidden = await fetchFeed(url)
    expect(eventFor({ feed: hidden, taskId: done })).toBeUndefined()
    expect(eventFor({ feed: hidden, taskId: unset })!.summary).toBe('T-112 unset')

    await updateFeed({ access: user.access, data: { includeCompleted: true } })
    const shown = await fetchFeed(url)
    expect(eventFor({ feed: shown, taskId: done })!.summary).toBe('✓ T-112 done')
    expect(eventFor({ feed: shown, taskId: unset })!.summary).toBe('T-112 unset')
  }, T)

  it('T-113 applies a settings change on the very next request without a new link', async () => {
    const { user, url } = await scenario({ scope: 'assigned', includeCompleted: false })
    const goal = await createGoal({ api: user.api, name: 'cf T-113' })
    const open = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-113 open', patch: { endDate: ymd(2) } })
    const done = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-113 done', patch: { endDate: ymd(2) } })
    await user.api.tasks.updateTask({ id: done, complete: true })
    expect(feedUids(await fetchFeed(url))).toEqual([])

    const visible = await updateFeed({ access: user.access, data: { scope: 'visible' } })
    expect(visible.url).toBe(url)
    expect(feedUids(await fetchFeed(url))).toEqual([uidOf(open)])

    const completed = await updateFeed({ access: user.access, data: { includeCompleted: true } })
    expect(completed.url).toBe(url)
    expect(feedUids(await fetchFeed(url))).toEqual([open, done].map(uidOf).sort())
  }, T)
})

describe('the .ics route: the window and the query string', () => {
  const windowCases: IcsWindowCase[] = [
    { name: 'end -30', start: null, end: -30, inFeed: true },
    { name: 'end -31', start: null, end: -31, inFeed: false },
    { name: 'end +365', start: null, end: 365, inFeed: true },
    { name: 'end +366', start: null, end: 366, inFeed: false },
    { name: 'range -40..+5', start: -40, end: 5, inFeed: true },
    { name: 'range -60..-31', start: -60, end: -31, inFeed: false },
    { name: 'range +365..+400', start: 365, end: 400, inFeed: true },
    { name: 'range -31..-30', start: -31, end: -30, inFeed: true },
  ]

  it('T-114 keeps tasks from 30 days back to 365 days ahead, by overlap', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-114' })
    let ids: number[] = []
    let feed: FeedParsed | null = null
    let today = ymd(0)
    // A run across midnight UTC builds the fixtures again against the day the server stamped
    for (let attempt = 0; attempt < 3; attempt++) {
      today = ymd(0)
      ids = []
      for (const shape of windowCases) {
        ids.push(await createFeedTask({
          api: user.api,
          goalId: goal.id,
          description: `T-114 ${shape.name}`,
          patch: {
            ...(shape.start !== null ? { startDate: addDays(today, shape.start) } : {}),
            ...(shape.end !== null ? { endDate: addDays(today, shape.end) } : {}),
          },
        }))
      }
      feed = await fetchFeed(url)
      if (feed.stampDay === today) break
      for (const id of ids) await user.api.tasks.deleteTask(id)
    }

    expect(feed!.stampDay).toBe(today)
    for (const [index, shape] of windowCases.entries()) {
      expect(eventFor({ feed: feed!, taskId: ids[index] }) !== undefined, shape.name).toBe(shape.inFeed)
    }
  }, T)

  it('T-115 ignores every query parameter', async () => {
    const { user, url } = await scenario({ scope: 'assigned' })
    const other = await feedUser({ ctx, prefix: 'cfio' })
    const foreign = await createGoal({ api: other.api, name: 'cf T-115 foreign' })
    await createFeedTask({ api: other.api, goalId: foreign.id, description: 'T-115 foreign', patch: { endDate: ymd(2) } })
    const goal = await createGoal({ api: user.api, name: 'cf T-115' })
    const mine = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-115 mine', patch: { endDate: ymd(2) } })
    await assign({ api: user.api, goalId: goal.id, taskId: mine, emails: [user.email] })
    const done = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-115 done', patch: { endDate: ymd(2) } })
    await assign({ api: user.api, goalId: goal.id, taskId: done, emails: [user.email] })
    await user.api.tasks.updateTask({ id: done, complete: true })
    await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-115 unassigned', patch: { endDate: ymd(2) } })
    await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-115 far past', patch: { endDate: ymd(-200) } })

    const plain = await fetchIcs({ url })
    const query = `?goalId=${foreign.id}&userId=${other.id}&from=1970-01-01&to=2100-01-01&scope=visible&includeCompleted=true&limit=1`
    const withQuery = await fetchIcs({ url: `${feedPath(url)}${query}` })

    expect(plain.status).toBe(200)
    expect(withQuery.status).toBe(200)
    expect(feedUids(parseFeed(plain.data))).toEqual([uidOf(mine)])
    expect(feedUids(parseFeed(withQuery.data))).toEqual([uidOf(mine)])
    expect(bodyWithoutStamps(withQuery.data)).toBe(bodyWithoutStamps(plain.data))
  }, T)

  it('T-116 never takes the host of a link from the request', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-116' })
    await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-116 task', patch: { endDate: ymd(2) } })
    const evil = { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http' }

    const plain = await fetchIcs({ url })
    const spoofed = await fetchIcs({ url, headers: evil })

    expect(spoofed.status).toBe(200)
    const plainFeed = parseFeed(plain.data)
    const spoofedFeed = parseFeed(spoofed.data)
    expect(spoofedFeed.events.map((event) => [event.uid, event.url])).toEqual(plainFeed.events.map((event) => [event.uid, event.url]))
    expect(spoofed.data).not.toContain('evil.example')

    const state = stateOf(await manage({ method: 'get', authorization: bearer(user.access), headers: evil }))
    expect(new URL(state.url!).host).toBe('api.public.example')
  }, T)
})

describe('the .ics route: the cap of 2000 events', () => {
  let owner: IcsScenario
  let goalId: number
  let today: string
  let todayId: number
  let futureIds: number[]
  let pastIds: number[]
  let feed: FeedParsed
  let elapsedMs: number

  async function seed(): Promise<void> {
    await ctx.db.query('delete from tasks.tasks where goal_id = $1', [goalId])
    today = ymd(0)
    todayId = await insertTask({ goalId, ownerId: owner.user.id, description: 'cap today', endDate: today })
    const future = await ctx.db.query<{ id: number }>(
      `insert into tasks.tasks (goal_id, description, end_date, owner, complete)
       select $1, 'cap +1 ' || g, $2::date + 1, $3, false from generate_series(1, 1990) g returning id`,
      [goalId, today, owner.user.id]
    )
    futureIds = future.rows.map((row) => row.id).sort((x, y) => x - y)
    pastIds = []
    for (let back = 1; back <= 11; back++) {
      pastIds.push(await insertTask({ goalId, ownerId: owner.user.id, description: `cap -${back}`, endDate: addDays(today, -back) }))
    }
  }

  beforeAll(async () => {
    owner = await scenario()
    goalId = (await createGoal({ api: owner.user.api, name: 'cf cap' })).id
    // A run across midnight UTC seeds again against the day the server stamped
    for (let attempt = 0; attempt < 3; attempt++) {
      await seed()
      const started = Date.now()
      const res = await fetchIcs({ url: owner.url })
      elapsedMs = Date.now() - started
      expect(res.status).toBe(200)
      feed = parseFeed(res.data)
      if (feed.stampDay === today) break
    }
  }, 180_000)

  afterAll(async () => {
    await ctx.db.query('delete from tasks.tasks where goal_id = $1', [goalId])
  })

  it('T-117 keeps exactly 2000 events: today, the upcoming ones by id, then the most recent past ones', () => {
    expect(feed.stampDay).toBe(today)
    expect(futureIds).toHaveLength(1990)
    expect(pastIds).toHaveLength(11)
    expect(1 + 1990 + 11).toBe(2002)

    const expected = [todayId, ...futureIds, ...pastIds.slice(0, 9)].map(uidOf)
    expect(feed.events).toHaveLength(2000)
    expect(feed.events.map((event) => event.uid)).toEqual(expected)
    expect(feed.events.map((event) => event.uid)).not.toContain(uidOf(pastIds[9]))
    expect(feed.events.map((event) => event.uid)).not.toContain(uidOf(pastIds[10]))
  })

  it('T-118 answers 2000 events in under 10 seconds', () => {
    expect(feed.events).toHaveLength(2000)
    expect(elapsedMs).toBeLessThan(10_000)
  })
})

describe('the .ics route: hostile text', () => {
  const titles = [
    'x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:pwn',
    'a\nATTACH:http://evil',
    ';,\\',
    'a\u0001b\u001bc',
    `${'\u{1F600}'.repeat(2500)}${'Ж'.repeat(2500)}`,
  ]
  const projectName = 'p;,\\\r\nEND:VCALENDAR'

  function expectWellFormed(args: IcsWellFormedArgs): void {
    const { body, eventCount } = args
    for (const line of rawLines(body)) {
      expect(Buffer.byteLength(line, 'utf8'), line.slice(0, 40)).toBeLessThanOrEqual(75)
    }
    const lines = unfold(body).split('\r\n')
    expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(eventCount)
    expect(lines.filter((line) => line === 'END:VCALENDAR')).toHaveLength(1)
    expect(lines.some((line) => line.startsWith('ATTACH'))).toBe(false)
    expect(lines.some((line) => line === 'BEGIN:VALARM')).toBe(false)
  }

  it('T-119 keeps one event per task whatever the title and project name hold', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-119' })
    await ctx.db.query('update tasks.goals set name = $1 where id = $2', [projectName, goal.id])
    const ids: number[] = []
    for (const title of titles) {
      ids.push(await createFeedTask({ api: user.api, goalId: goal.id, description: title, patch: { endDate: ymd(2) } }))
    }

    const res = await fetchIcs({ url })
    expect(res.status).toBe(200)
    const feed = parseFeed(res.data)

    expectWellFormed({ body: res.data, eventCount: feed.events.length })
    for (const id of ids) {
      const stored = await user.api.tasks.fetchTaskById(id)
      const matching = feed.events.filter((event) => event.uid === uidOf(id))
      expect(matching).toHaveLength(1)
      expect(matching[0].summary).toBe(expectedSummary(stored!.description))
      expect(matching[0].description.startsWith('Project: p;,\\')).toBe(true)
    }
    expect(feed.events.filter((event) => ids.map(uidOf).includes(event.uid))).toHaveLength(titles.length)
  }, T)

  it('T-120 handles the same text in a task written straight into the database, as an integration import does', async () => {
    const { user, url } = await scenario()
    const goal = await createGoal({ api: user.api, name: 'cf T-120' })
    await ctx.db.query('update tasks.goals set name = $1 where id = $2', [projectName, goal.id])
    const ids: number[] = []
    for (const title of [titles[0], titles[1], titles[2], 'a\u0001b\u001bc\u007f', titles[4]]) {
      ids.push(await insertTask({ goalId: goal.id, ownerId: user.id, description: title, endDate: ymd(2), sourceUrl: 'https://github.example/o/r/issues/1' }))
    }

    const res = await fetchIcs({ url })
    expect(res.status).toBe(200)
    const feed = parseFeed(res.data)

    expectWellFormed({ body: res.data, eventCount: feed.events.length })
    for (const id of ids) {
      const stored = await ctx.db.query<{ description: string }>('select description from tasks.tasks where id = $1', [id])
      const matching = feed.events.filter((event) => event.uid === uidOf(id))
      expect(matching).toHaveLength(1)
      expect(matching[0].summary).toBe(expectedSummary(stored.rows[0].description))
    }
    expect(unfold(res.data)).not.toContain('github.example')
  }, T)
})

describe('the .ics route: language', () => {
  it('T-121 writes the event text in the language saved with the feed; the calendar name stays TaskView', async () => {
    const { user, url } = await scenario({ locale: 'ru' })
    const goal = await createGoal({ api: user.api, name: 'cf T-121' })
    const taskId = await createFeedTask({ api: user.api, goalId: goal.id, description: 'T-121 mine', patch: { endDate: ymd(2) } })
    await assign({ api: user.api, goalId: goal.id, taskId, emails: [user.email] })
    const untitled = await insertTask({ goalId: goal.id, ownerId: user.id, description: null, endDate: ymd(2) })

    const ru = await fetchFeed(url)
    const ruLines = eventFor({ feed: ru, taskId })!.description.split('\n')
    expect(ruLines[0]).toBe(`Проект: ${goal.name}`)
    expect(ruLines[1]).toBe('Назначено вам')
    expect(ru.calendarProps['X-WR-CALNAME']).toBe('TaskView')

    await updateFeed({ access: user.access, data: { locale: 'de' } })
    const de = await fetchFeed(url)
    expect(eventFor({ feed: de, taskId })!.description.startsWith('Projekt: ')).toBe(true)
    expect(eventFor({ feed: de, taskId: untitled })!.summary).toBe('Aufgabe ohne Titel')
    expect(de.calendarProps['X-WR-CALNAME']).toBe('TaskView')
  }, T)
})
