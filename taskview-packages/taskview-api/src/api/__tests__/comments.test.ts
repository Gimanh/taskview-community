import type { TvApi } from '@/tv'
import { TvPermissions } from '@/api/permissions'
import { NotificationType } from '@/api/notifications.api.types'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initApi } from './init-api'

/**
 * Comments of a task through the API client: the owner and a member with the default
 * executor role (reads and writes comments, does not moderate them).
 */
describe('Task comments', () => {
  let owner: TvApi
  let member: TvApi
  let memberEmail: string
  let ownerEmail: string
  let goalId: number
  let taskId: number
  let memberUserId: number

  beforeAll(async () => {
    const init = await initApi()
    owner = init.$tvApi
    member = init.$tvApiForSecondUser
    memberEmail = init.user2Email
    ownerEmail = init.user1Email

    const goal = await owner.goals.createGoal({ name: `comments-${Date.now()}` })
    goalId = goal!.id!
    const task = await owner.tasks.createTask({ goalId, description: 'comments contract' })
    taskId = task!.id

    const invited = await owner.collaboration.inviteUserToGoal({ goalId, email: memberEmail })
    const executor = (await owner.collaboration.fetchRolesForGoal(goalId))!.find((role) => role.name === 'executor')
    await owner.collaboration.toggleUserRoles({ userId: invited!.id, goalId, roles: [executor!.id] })

    const mentionable = await owner.comments.mentionable(taskId)
    memberUserId = mentionable.find((user) => user.name === memberEmail)!.userId
  })

  afterAll(async () => {
    await owner.goals.deleteGoal(goalId).catch(() => {})
  })

  it('gives the default roles of a new project their comment permissions', async () => {
    const catalogue = await owner.collaboration.fetchAllPermissions()
    const nameById = new Map(catalogue!.map((permission) => [permission.id, permission.name]))
    const roles = await owner.collaboration.fetchRolesForGoal(goalId)
    const matrix = await owner.collaboration.fetchRoleToPermissionsForGoal(goalId)
    const commentPermissionsOf = (roleName: string) => {
      const role = roles!.find((item) => item.name === roleName)
      return matrix!
        .filter((row) => row.roleId === role!.id)
        .map((row) => nameById.get(row.permissionId as number) as string)
        .filter((name) => name.startsWith('comment_'))
        .sort()
    }

    expect(commentPermissionsOf('editor')).toEqual([
      TvPermissions.COMMENT_CAN_ADD,
      TvPermissions.COMMENT_CAN_MANAGE,
      TvPermissions.COMMENT_CAN_VIEW,
    ])
    expect(commentPermissionsOf('executor')).toEqual([TvPermissions.COMMENT_CAN_ADD, TvPermissions.COMMENT_CAN_VIEW])
  })

  it('reports the limits of the server', async () => {
    const config = await owner.comments.config()

    expect(config.maxBodyLength).toBeGreaterThan(0)
    expect(config.maxFiles).toBeGreaterThanOrEqual(0)
  })

  it('offers the owner and the member for a mention', async () => {
    const names = (await owner.comments.mentionable(taskId)).map((user) => user.name)

    expect(names).toEqual(expect.arrayContaining([ownerEmail, memberEmail]))
  })

  it('runs a thread: comment, reply, edit, delete', async () => {
    const root = await owner.comments.create({ taskId, body: '<p>root <script>alert(1)</script></p>' })
    expect(root.body).toBe('<p>root </p>')
    expect(root.author?.name).toBe(ownerEmail)
    expect(root.parentId).toBeNull()

    const reply = await member.comments.create({ taskId, parentId: root.id, body: '<p>reply</p>' })
    expect(reply.parentId).toBe(root.id)
    expect(reply.author?.name).toBe(memberEmail)

    const edited = await member.comments.update({ commentId: reply.id, body: '<p>reply, edited</p>' })
    expect(edited.body).toBe('<p>reply, edited</p>')
    expect(edited.editedAt).not.toBeNull()

    const page = await member.comments.list({ taskId })
    const listed = page.items.find((item) => item.id === root.id)
    expect(listed?.replies.map((item) => item.id)).toEqual([reply.id])
    expect((await owner.comments.getById(root.id)).replies).toHaveLength(1)

    const around = await member.comments.list({ taskId, aroundId: reply.id })
    expect(around.items.map((item) => item.id)).toContain(root.id)
    expect(around.nextAfterId).toBeNull()
    expect((await member.comments.list({ taskId, afterId: root.id })).items.map((item) => item.id)).not.toContain(root.id)

    await expect(member.comments.update({ commentId: root.id, body: '<p>not mine</p>' })).rejects.toMatchObject({ response: { status: 403 } })
    await expect(member.comments.remove(root.id)).rejects.toMatchObject({ response: { status: 403 } })

    await owner.comments.remove(root.id)
    const placeholder = (await member.comments.list({ taskId })).items.find((item) => item.id === root.id)
    expect(placeholder).toMatchObject({ deleted: true, body: '', author: null })

    await member.comments.remove(reply.id)
    expect((await owner.comments.list({ taskId })).items.find((item) => item.id === root.id)).toBeUndefined()
  })

  it('pins a comment for everyone and unpins it', async () => {
    const root = await owner.comments.create({ taskId, body: '<p>decision</p>' })
    expect(root.pinnedAt).toBeNull()

    const pin = await member.comments.setPinned({ commentId: root.id, pinned: true })
    expect(pin).toMatchObject({ commentId: root.id })
    expect(pin.pinnedAt).not.toBeNull()

    expect((await owner.comments.pinned(taskId)).map((item) => item.id)).toEqual([root.id])
    expect((await owner.comments.getById(root.id)).pinnedAt).toBe(pin.pinnedAt)

    expect((await owner.comments.setPinned({ commentId: root.id, pinned: false })).pinnedAt).toBeNull()
    expect(await member.comments.pinned(taskId)).toEqual([])
    await owner.comments.remove(root.id)
  })

  it('marks a comment as a decision for everyone, apart from pinning, and unmarks it', async () => {
    const root = await owner.comments.create({ taskId, body: '<p>we ship on Friday</p>' })
    expect(root.decidedAt).toBeNull()

    const decision = await member.comments.setDecision({ commentId: root.id, decided: true })
    expect(decision).toMatchObject({ commentId: root.id })
    expect(decision.decidedAt).not.toBeNull()

    expect((await owner.comments.decisions(taskId)).map((item) => item.id)).toEqual([root.id])
    expect(await owner.comments.pinned(taskId)).toEqual([])
    expect((await owner.comments.getById(root.id)).decidedAt).toBe(decision.decidedAt)

    expect((await owner.comments.setDecision({ commentId: root.id, decided: false })).decidedAt).toBeNull()
    expect(await member.comments.decisions(taskId)).toEqual([])
    await owner.comments.remove(root.id)
  })

  it('notifies a mentioned member with a link to the comment', async () => {
    const mention = `<span data-type="mention" data-id="${memberUserId}" data-label="x" class="mention">@x</span>`
    const comment = await owner.comments.create({ taskId, body: `<p>${mention} please look</p>` })
    expect(comment.body).toContain(`@${memberEmail}`)

    let found
    for (let attempt = 0; attempt < 40 && !found; attempt++) {
      const result = await member.notifications.fetch()
      found = result!.notifications.find((item) => item.commentId === comment.id)
      if (!found) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(found).toMatchObject({ type: NotificationType.MENTION, taskId, commentId: comment.id })
  })

  it('keeps the follow choice and the read position of each user', async () => {
    const comment = await owner.comments.create({ taskId, body: '<p>to read</p>' })

    expect((await owner.comments.taskState(taskId)).following).toBe(true)
    const read = await member.comments.setTaskState({ taskId, read: true })
    expect(read.lastReadCommentId).toBe(comment.id)

    expect((await member.comments.setTaskState({ taskId, following: false })).following).toBe(false)
    expect((await member.comments.taskState(taskId)).following).toBe(false)
    expect((await member.comments.setTaskState({ taskId, following: true })).following).toBe(true)
  })
})
