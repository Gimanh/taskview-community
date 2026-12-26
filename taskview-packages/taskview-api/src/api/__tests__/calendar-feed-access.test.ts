import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { TvPermissions } from '@/api/permissions'
import { initApi } from './init-api'
import { openTestDb } from './test-db'
import { ymd } from './test-helpers'
import type { AuthTestContext } from './auth-test-helpers.types'
import {
  APP_URL,
  assign,
  createFeedTask,
  createGoal,
  enableFeed,
  eventFor,
  feedUids,
  feedUser,
  fetchFeed,
  fetchIcs,
  permissionId,
  personalOrg,
  setBlock,
  shareGoal,
  uidOf,
  unfold,
  updateFeed,
} from './calendar-feed-test-helpers'
import type { FeedEventLookupArgs } from './calendar-feed-test-helpers.types'
import type { AccessOrg, AccessOrgArgs, AccessOrgCleanup, AccessToggleArgs, AccessWorld } from './calendar-feed-access.test.types'

/**
 * Access is resolved again on every request of the feed (AC-10, AC-11): every check fetches the feed
 * once before the change, to warm any permission cache, and again right after it.
 */
const ctx = {} as AuthTestContext
const orgsToDelete: AccessOrgCleanup[] = []
const T = 60_000

const G_ROLE = [
  TvPermissions.GOAL_CAN_WATCH_CONTENT,
  TvPermissions.COMPONENT_CAN_WATCH_CONTENT,
  TvPermissions.TASK_CAN_WATCH_ASSIGNED_USERS,
  TvPermissions.TASK_CAN_WATCH_SUBTASKS,
]

beforeAll(async () => {
  const init = await initApi()
  ctx.ownerApi = init.$tvApi
  ctx.db = await openTestDb()
  const org = await ctx.ownerApi.organizations.create({ name: `Calendar feed access org ${Date.now()}` })
  ctx.orgId = org.id
})

afterAll(async () => {
  for (const org of orgsToDelete) await org.api.organizations.delete(org.id).catch(() => {})
  await ctx.ownerApi.organizations.delete(ctx.orgId).catch(() => {})
  await ctx.db.end()
})

async function organization(args: AccessOrgArgs): Promise<AccessOrg> {
  const org = await args.owner.api.organizations.create({ name: `cf access ${Date.now()}` })
  orgsToDelete.push({ api: args.owner.api, id: org.id })
  for (const email of args.members) {
    await args.owner.api.organizations.addMember({ organizationId: org.id, email, role: 'member' })
  }
  return { id: org.id, slug: org.slug }
}

async function world(): Promise<AccessWorld> {
  const a = await feedUser({ ctx, prefix: 'cfa' })
  const aOrg = await personalOrg(a.api)
  const state = await enableFeed({ user: a })
  await updateFeed({ access: a.access, data: { scope: 'visible' } })
  const o = await feedUser({ ctx, prefix: 'cfao' })
  const x = await organization({ owner: o, members: [a.email] })

  const g = await createGoal({ api: o.api, name: 'cf G', organizationId: x.id })
  const gShare = await shareGoal({ ownerApi: o.api, goalId: g.id, email: a.email, role: G_ROLE })
  const gTask = await createFeedTask({ api: o.api, goalId: g.id, description: 'G task', patch: { endDate: ymd(2) } })
  await assign({ api: o.api, goalId: g.id, taskId: gTask, emails: [a.email] })

  const g2 = await createGoal({ api: o.api, name: 'cf G2', organizationId: x.id })
  await shareGoal({ ownerApi: o.api, goalId: g2.id, email: a.email, role: 'editor' })
  const g2Task = await createFeedTask({ api: o.api, goalId: g2.id, description: 'G2 task', patch: { endDate: ymd(3) } })

  const personal = await createGoal({ api: a.api, name: 'cf personal' })
  const personalTask = await createFeedTask({ api: a.api, goalId: personal.id, description: 'personal task', patch: { endDate: ymd(4) } })
  await assign({ api: a.api, goalId: personal.id, taskId: personalTask, emails: [a.email] })

  return { a, aOrg, url: state.url, o, x, g, gRoleId: gShare.roleId, gCollabId: gShare.collabId, gTask, g2, g2Task, personal, personalTask }
}

function has(args: FeedEventLookupArgs): boolean {
  return eventFor(args) !== undefined
}

async function toggleGPermission(args: AccessToggleArgs): Promise<void> {
  const id = await permissionId({ api: args.world.o.api, name: args.permission })
  const toggled = await args.world.o.api.collaboration.toggleRolePermission({ roleId: args.world.gRoleId, permissionId: id })
  expect(toggled?.add).toBe(args.on)
}

describe('the feed follows project access on every request', () => {
  it('T-122 drops the tasks of a project the user was removed from', async () => {
    const w = await world()
    const before = await fetchFeed(w.url)
    expect(has({ feed: before, taskId: w.gTask })).toBe(true)

    expect(await w.o.api.collaboration.deleteUserFromGoal({ goalId: w.g.id, id: w.gCollabId })).toBe(true)

    const after = await fetchFeed(w.url)
    expect(has({ feed: after, taskId: w.gTask })).toBe(false)
    expect(has({ feed: after, taskId: w.g2Task })).toBe(true)
    expect(has({ feed: after, taskId: w.personalTask })).toBe(true)
  }, T)

  it('T-123 drops the tasks when the role loses the right to see them and brings them back when it is given again', async () => {
    const w = await world()
    expect(has({ feed: await fetchFeed(w.url), taskId: w.gTask })).toBe(true)

    await toggleGPermission({ world: w, permission: TvPermissions.COMPONENT_CAN_WATCH_CONTENT, on: false })
    const without = await fetchFeed(w.url)
    expect(has({ feed: without, taskId: w.gTask })).toBe(false)
    expect(has({ feed: without, taskId: w.g2Task })).toBe(true)

    await toggleGPermission({ world: w, permission: TvPermissions.COMPONENT_CAN_WATCH_CONTENT, on: true })
    expect(has({ feed: await fetchFeed(w.url), taskId: w.gTask })).toBe(true)
  }, T)

  it('T-124 drops every task of an organization the user was removed from, in both scopes, including assigned ones', async () => {
    const w = await world()
    const z = await organization({ owner: w.o, members: [w.a.email] })
    const zGoal = await createGoal({ api: w.o.api, name: 'cf Z', organizationId: z.id })
    await shareGoal({ ownerApi: w.o.api, goalId: zGoal.id, email: w.a.email, role: 'editor' })
    const zTask = await createFeedTask({ api: w.o.api, goalId: zGoal.id, description: 'Z task', patch: { endDate: ymd(2) } })
    await assign({ api: w.o.api, goalId: zGoal.id, taskId: zTask, emails: [w.a.email] })
    const before = await fetchFeed(w.url)
    expect([w.gTask, w.g2Task, zTask, w.personalTask].every((id) => has({ feed: before, taskId: id }))).toBe(true)

    await w.o.api.organizations.removeMember({ organizationId: w.x.id, email: w.a.email })

    const visible = await fetchFeed(w.url)
    expect(has({ feed: visible, taskId: w.gTask })).toBe(false)
    expect(has({ feed: visible, taskId: w.g2Task })).toBe(false)
    expect(has({ feed: visible, taskId: zTask })).toBe(true)
    expect(has({ feed: visible, taskId: w.personalTask })).toBe(true)

    await updateFeed({ access: w.a.access, data: { scope: 'assigned' } })
    const assigned = await fetchFeed(w.url)
    expect(has({ feed: assigned, taskId: w.gTask })).toBe(false)
    expect(feedUids(assigned)).toEqual([zTask, w.personalTask].map(uidOf).sort())
  }, T)

  it('T-125 stops while the account is blocked and works again with the same link once it is unblocked', async () => {
    const w = await world()
    expect((await fetchIcs({ url: w.url })).status).toBe(200)

    await setBlock({ db: ctx.db, userId: w.a.id, block: 1 })
    try {
      const blocked = await fetchIcs({ url: w.url })
      expect(blocked.status).toBe(404)
      expect(blocked.data).toBe('Not found')
    } finally {
      await setBlock({ db: ctx.db, userId: w.a.id, block: 0 })
    }

    expect((await fetchIcs({ url: w.url })).status).toBe(200)
  }, T)

  it('T-126 matches assignments by the current e-mail of the account', async () => {
    const w = await world()
    await updateFeed({ access: w.a.access, data: { scope: 'assigned' } })
    expect(has({ feed: await fetchFeed(w.url), taskId: w.personalTask })).toBe(true)

    const changed = `n${w.a.email}`.slice(0, 50)
    await ctx.db.query('update tv_auth.users set email = $1 where id = $2', [changed, w.a.id])
    try {
      const res = await fetchIcs({ url: w.url })
      expect(res.status).toBe(200)
      const after = await fetchFeed(w.url)
      expect(has({ feed: after, taskId: w.personalTask })).toBe(false)
      expect(has({ feed: after, taskId: w.gTask })).toBe(false)
    } finally {
      await ctx.db.query('update tv_auth.users set email = $1 where id = $2', [w.a.email, w.a.id])
    }
  }, T)

  it('T-127 never shows tasks of another organization, even with a collaborator row and assignments forged in the database', async () => {
    const w = await world()
    const o2 = await feedUser({ ctx, prefix: 'cfao2' })
    const y = await organization({ owner: o2, members: [] })
    const gy = await createGoal({ api: o2.api, name: 'cf GY', organizationId: y.id })
    const y1 = await createFeedTask({ api: o2.api, goalId: gy.id, description: 'GY one', patch: { endDate: ymd(2) } })
    const y2 = await createFeedTask({ api: o2.api, goalId: gy.id, description: 'GY two', patch: { endDate: ymd(2) } })
    const collab = await ctx.db.query<{ id: number }>('select id from collaboration.users where email = $1', [w.a.email])
    expect(collab.rowCount).toBe(1)
    await ctx.db.query('insert into collaboration.users_to_goals (user_id, goal_id) values ($1, $2)', [collab.rows[0].id, gy.id])
    for (const taskId of [y1, y2]) {
      await ctx.db.query('insert into tasks_auth.task_assignee (task_id, collab_user_id) values ($1, $2)', [taskId, collab.rows[0].id])
    }

    for (const scope of ['visible', 'assigned'] as const) {
      await updateFeed({ access: w.a.access, data: { scope } })
      const feed = await fetchFeed(w.url)
      expect(has({ feed, taskId: y1 }), scope).toBe(false)
      expect(has({ feed, taskId: y2 }), scope).toBe(false)
      expect(has({ feed, taskId: w.personalTask }), scope).toBe(true)
    }
  }, T)

  it("T-128 gives each owner exactly their own tasks and never another user's private ones", async () => {
    const owners = await Promise.all([feedUser({ ctx, prefix: 'cfa' }), feedUser({ ctx, prefix: 'cfb' })])
    const fixtures = []
    for (const owner of owners) {
      const state = await enableFeed({ user: owner })
      await updateFeed({ access: owner.access, data: { scope: 'visible' } })
      const goal = await createGoal({ api: owner.api, name: 'cf private' })
      const tasks = [
        await createFeedTask({ api: owner.api, goalId: goal.id, description: 'private one', patch: { endDate: ymd(2) } }),
        await createFeedTask({ api: owner.api, goalId: goal.id, description: 'private two', patch: { endDate: ymd(9) } }),
      ]
      fixtures.push({ url: state.url, tasks })
    }

    for (const fixture of fixtures) {
      expect(feedUids(await fetchFeed(fixture.url))).toEqual(fixture.tasks.map(uidOf).sort())
    }
  }, T)

  it('T-129 leaves out archived projects, own and shared, until they are unarchived', async () => {
    const w = await world()
    expect(has({ feed: await fetchFeed(w.url), taskId: w.personalTask })).toBe(true)

    await w.a.api.goals.updateGoal({ id: w.personal.id, archive: 1 })
    await w.o.api.goals.updateGoal({ id: w.g2.id, archive: 1 })
    const archived = await fetchFeed(w.url)
    expect(has({ feed: archived, taskId: w.personalTask })).toBe(false)
    expect(has({ feed: archived, taskId: w.g2Task })).toBe(false)
    expect(has({ feed: archived, taskId: w.gTask })).toBe(true)

    await w.a.api.goals.updateGoal({ id: w.personal.id, archive: 0 })
    await w.o.api.goals.updateGoal({ id: w.g2.id, archive: 0 })
    const restored = await fetchFeed(w.url)
    expect(has({ feed: restored, taskId: w.personalTask })).toBe(true)
    expect(has({ feed: restored, taskId: w.g2Task })).toBe(true)
  }, T)

  it('T-130 shows subtasks only where the role may watch subtasks, assigned or not', async () => {
    const w = await world()
    const limited = await createGoal({ api: w.o.api, name: 'cf no subtasks', organizationId: w.x.id })
    await shareGoal({
      ownerApi: w.o.api,
      goalId: limited.id,
      email: w.a.email,
      role: [TvPermissions.GOAL_CAN_WATCH_CONTENT, TvPermissions.COMPONENT_CAN_WATCH_CONTENT],
    })
    const pairs = []
    for (const goalId of [w.g.id, limited.id]) {
      const parent = await createFeedTask({ api: w.o.api, goalId, description: 'parent', patch: { endDate: ymd(2) } })
      await assign({ api: w.o.api, goalId, taskId: parent, emails: [w.a.email] })
      const child = await createFeedTask({ api: w.o.api, goalId, description: 'subtask', patch: { parentId: parent, endDate: ymd(2) } })
      await assign({ api: w.o.api, goalId, taskId: child, emails: [w.a.email] })
      pairs.push({ parent, child })
    }
    const parentRow = await ctx.db.query<{ parent_id: number | null }>('select parent_id from tasks.tasks where id = $1', [pairs[0].child])
    expect(parentRow.rows[0].parent_id).toBe(pairs[0].parent)
    const [watched, hidden] = pairs

    for (const scope of ['visible', 'assigned'] as const) {
      await updateFeed({ access: w.a.access, data: { scope } })
      const feed = await fetchFeed(w.url)
      expect(has({ feed, taskId: watched.parent }), `${scope} parent`).toBe(true)
      expect(has({ feed, taskId: watched.child }), `${scope} child`).toBe(true)
      expect(eventFor({ feed, taskId: watched.child })?.description.split('\n')[1]).toBe('Subtask of: parent')
      expect(has({ feed, taskId: hidden.parent }), `${scope} limited parent`).toBe(true)
      expect(has({ feed, taskId: hidden.child }), `${scope} limited child`).toBe(false)
    }

    await toggleGPermission({ world: w, permission: TvPermissions.TASK_CAN_WATCH_SUBTASKS, on: false })
    const revoked = await fetchFeed(w.url)
    expect(has({ feed: revoked, taskId: watched.child })).toBe(false)
    expect(has({ feed: revoked, taskId: watched.parent })).toBe(true)
  }, T)

  it('T-131 shows "you" but no count of others when the role may not see assignees', async () => {
    const w = await world()
    const b = await feedUser({ ctx, prefix: 'cfb' })
    await toggleGPermission({ world: w, permission: TvPermissions.TASK_CAN_WATCH_ASSIGNED_USERS, on: false })
    const both = await createFeedTask({ api: w.o.api, goalId: w.g.id, description: 'A and B', patch: { endDate: ymd(2) } })
    await assign({ api: w.o.api, goalId: w.g.id, taskId: both, emails: [w.a.email, b.email] })
    const onlyB = await createFeedTask({ api: w.o.api, goalId: w.g.id, description: 'only B', patch: { endDate: ymd(2) } })
    await assign({ api: w.o.api, goalId: w.g.id, taskId: onlyB, emails: [b.email] })

    await updateFeed({ access: w.a.access, data: { scope: 'assigned' } })
    const assigned = await fetchFeed(w.url)
    const mine = eventFor({ feed: assigned, taskId: both })!.description.split('\n')
    expect(mine[1]).toBe('Assigned to you')
    expect(mine.join('\n')).not.toContain('+1')

    await updateFeed({ access: w.a.access, data: { scope: 'visible' } })
    const res = await fetchIcs({ url: w.url })
    const visible = await fetchFeed(w.url)
    const others = eventFor({ feed: visible, taskId: onlyB })!.description.split('\n')
    expect(others).toHaveLength(2)
    expect(others[0]).toBe(`Project: ${w.g.name}`)
    expect(others[1].startsWith('Open in TaskView: ')).toBe(true)
    expect(unfold(res.data)).not.toContain(b.email)
  }, T)

  it('T-132 shows the counts once the role may see assignees', async () => {
    const w = await world()
    const b = await feedUser({ ctx, prefix: 'cfb' })
    const both = await createFeedTask({ api: w.o.api, goalId: w.g.id, description: 'A and B', patch: { endDate: ymd(2) } })
    await assign({ api: w.o.api, goalId: w.g.id, taskId: both, emails: [w.a.email, b.email] })
    const onlyB = await createFeedTask({ api: w.o.api, goalId: w.g.id, description: 'only B', patch: { endDate: ymd(2) } })
    await assign({ api: w.o.api, goalId: w.g.id, taskId: onlyB, emails: [b.email] })

    const res = await fetchIcs({ url: w.url })
    const feed = await fetchFeed(w.url)

    expect(eventFor({ feed, taskId: both })!.description.split('\n')[1]).toBe('Assigned to you and 1 more')
    expect(eventFor({ feed, taskId: onlyB })!.description.split('\n')[1]).toBe('Number of assignees: 1')
    expect(unfold(res.data)).not.toContain(b.email)
  }, T)

  it('T-133 collects tasks from the personal workspace and from every organization, each with its own slug', async () => {
    const w = await world()
    const z = await organization({ owner: w.o, members: [w.a.email] })
    const zGoal = await createGoal({ api: w.o.api, name: 'cf Z', organizationId: z.id })
    await shareGoal({ ownerApi: w.o.api, goalId: zGoal.id, email: w.a.email, role: 'editor' })
    const zTask = await createFeedTask({ api: w.o.api, goalId: zGoal.id, description: 'Z task', patch: { endDate: ymd(2) } })

    const feed = await fetchFeed(w.url)

    const expectations = [
      { taskId: w.personalTask, slug: w.aOrg.slug, goalId: w.personal.id },
      { taskId: w.gTask, slug: w.x.slug, goalId: w.g.id },
      { taskId: zTask, slug: z.slug, goalId: zGoal.id },
    ]
    for (const item of expectations) {
      expect(eventFor({ feed, taskId: item.taskId })!.url).toBe(`${APP_URL}/${encodeURIComponent(item.slug)}/${item.goalId}/-1401/${item.taskId}`)
    }
  }, T)

  it('T-134 drops the tasks of a deleted project and of a deleted organization, and keeps answering', async () => {
    const w = await world()
    expect(has({ feed: await fetchFeed(w.url), taskId: w.gTask })).toBe(true)

    await w.o.api.goals.deleteGoal(w.g.id)
    const afterGoal = await fetchFeed(w.url)
    expect(has({ feed: afterGoal, taskId: w.gTask })).toBe(false)
    expect(has({ feed: afterGoal, taskId: w.g2Task })).toBe(true)

    await w.o.api.organizations.delete(w.x.id)
    const res = await fetchIcs({ url: w.url })
    expect(res.status).toBe(200)
    const afterOrg = await fetchFeed(w.url)
    expect(has({ feed: afterOrg, taskId: w.g2Task })).toBe(false)
    expect(has({ feed: afterOrg, taskId: w.personalTask })).toBe(true)
  }, T)

  it('T-135 is not narrowed by the API tokens of the owner', async () => {
    const w = await world()
    const before = feedUids(await fetchFeed(w.url))

    const token = await w.a.api.apiTokens.create({
      name: `cf narrow ${Date.now()}`,
      allowedPermissions: [TvPermissions.GOAL_CAN_WATCH_CONTENT],
      allowedGoalIds: [w.personal.id],
    })
    expect(token?.token).toMatch(/^tvk_/)

    const after = feedUids(await fetchFeed(w.url))
    expect(after).toEqual(before)
    expect(after).toEqual(expect.arrayContaining([w.gTask, w.g2Task, w.personalTask].map(uidOf)))
  }, T)
})
