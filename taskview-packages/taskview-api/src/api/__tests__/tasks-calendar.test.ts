import { TvApi } from '@/tv'
import { TvPermissions } from '@/api/permissions'
import { ALL_TASKS_LIST_ID } from '@/api/tasks.api.types'
import type { TaskArgFetch } from '@/api/tasks.api.types'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initApi } from './init-api'
import { ymd } from './test-helpers'

/**
 * The project calendar loads its period through the task list endpoint. Subtasks come with it only
 * when the calendar asks for them and the role may watch subtasks; the list view never gets them.
 */
describe('Project calendar tasks', () => {
  let ownerApi: TvApi
  let memberApi: TvApi
  let memberEmail: string
  const goalIds: number[] = []

  beforeAll(async () => {
    const init = await initApi()
    ownerApi = init.$tvApi
    memberApi = init.$tvApiForSecondUser
    memberEmail = init.user2Email
  })

  afterAll(async () => {
    for (const id of goalIds) await ownerApi.goals.deleteGoal(id).catch(() => {})
  })

  async function createGoalWithSubtask() {
    const goal = await ownerApi.goals.createGoal({ name: `Project calendar ${Date.now()}` })
    if (!goal) throw new Error('Failed to create goal')
    goalIds.push(goal.id)
    const parent = await ownerApi.tasks.createTask({ goalId: goal.id, description: `Parent ${Date.now()}`, endDate: ymd(1) })
    if (!parent) throw new Error('Failed to create task')
    const child = await ownerApi.tasks.createTask({ goalId: goal.id, description: 'Subtask', parentId: parent.id, endDate: ymd(2) })
    if (!child) throw new Error('Failed to create subtask')
    return { goal, parent, child }
  }

  async function shareWithMember(goalId: number, permissionNames: string[]) {
    const collab = await ownerApi.collaboration.inviteUserToGoal({ email: memberEmail, goalId })
    if (!collab) throw new Error('Failed to invite the member')
    const role = await ownerApi.collaboration.createRoleForGoal({ goalId, roleName: `Viewer ${Date.now()}` })
    if (!role) throw new Error('Failed to create role')
    const permissions = await ownerApi.collaboration.fetchAllPermissions()
    for (const name of permissionNames) {
      const permission = permissions.find((item) => item.name === name)
      if (!permission) throw new Error(`Permission "${name}" is not in DB`)
      await ownerApi.collaboration.toggleRolePermission({ roleId: role.id, permissionId: permission.id })
    }
    await ownerApi.collaboration.toggleUserRoles({ goalId, userId: collab.id, roles: [role.id] })
  }

  function period(goalId: number, extra: Partial<TaskArgFetch> = {}): TaskArgFetch {
    return {
      goalId,
      componentId: ALL_TASKS_LIST_ID,
      page: 0,
      showCompleted: 0,
      ignoreCompleted: true,
      firstNew: 0,
      unlimited: true,
      dateFrom: ymd(0),
      dateTo: ymd(10),
      ...extra,
    }
  }

  it('returns the subtasks of the period, with their parent, when they are asked for', async () => {
    const { goal, parent, child } = await createGoalWithSubtask()

    const tasks = await ownerApi.tasks.fetch(period(goal.id, { includeSubtasks: true }))

    expect(tasks!.map((task) => task.id)).toEqual(expect.arrayContaining([parent.id, child.id]))
    expect(tasks!.find((task) => task.id === child.id)?.parent).toEqual({ id: parent.id, description: parent.description })
    expect(tasks!.find((task) => task.id === parent.id)?.parent).toBeNull()
  })

  it('leaves subtasks out when they are not asked for, as the list view does', async () => {
    const { goal, parent, child } = await createGoalWithSubtask()

    const tasks = await ownerApi.tasks.fetch(period(goal.id))
    const list = await ownerApi.tasks.fetch({ goalId: goal.id, componentId: ALL_TASKS_LIST_ID, page: 0, showCompleted: 0, firstNew: 0 })

    expect(tasks!.map((task) => task.id)).toContain(parent.id)
    expect(tasks!.map((task) => task.id)).not.toContain(child.id)
    expect(tasks!.find((task) => task.id === parent.id)).not.toHaveProperty('parent')
    expect(list!.map((task) => task.id)).not.toContain(child.id)
  })

  it('leaves subtasks out when the role may not watch them', async () => {
    const watched = await createGoalWithSubtask()
    const hidden = await createGoalWithSubtask()
    const base = [TvPermissions.GOAL_CAN_WATCH_CONTENT, TvPermissions.COMPONENT_CAN_WATCH_CONTENT]
    await shareWithMember(watched.goal.id, [...base, TvPermissions.TASK_CAN_WATCH_SUBTASKS])
    await shareWithMember(hidden.goal.id, base)

    const seen = await memberApi.tasks.fetch(period(watched.goal.id, { includeSubtasks: true }))
    const notSeen = await memberApi.tasks.fetch(period(hidden.goal.id, { includeSubtasks: true }))

    expect(seen!.map((task) => task.id)).toEqual(expect.arrayContaining([watched.parent.id, watched.child.id]))
    expect(notSeen!.map((task) => task.id)).toContain(hidden.parent.id)
    expect(notSeen!.map((task) => task.id)).not.toContain(hidden.child.id)
  })
})
