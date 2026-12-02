import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { registerGoalsTools } from '../../tools/goals.js'
import { registerTasksTools } from '../../tools/tasks.js'
import { registerCommentsTools } from '../../tools/comments.js'
import { captureServer, call, parse, api, ts } from './setup.js'

const { server, tools } = captureServer()
registerGoalsTools(server, api)
registerTasksTools({ server, api })
registerCommentsTools(server, api)

let goalId: number
let taskId: number

beforeAll(async () => {
  goalId = parse(await call(tools, 'create_goal', { name: `Comments MCP Test ${ts()}` })).id
  taskId = parse(await call(tools, 'create_task', { goalId, description: `task with comments ${ts()}` })).id
})

afterAll(async () => {
  await call(tools, 'delete_goal', { goalId }).catch(() => {})
})

describe('comments integration', () => {
  it('reports the comment limits', async () => {
    const config = parse(await call(tools, 'get_comments_config'))
    expect(config.maxBodyLength).toBeGreaterThan(0)
    expect(config.maxFiles).toBeGreaterThan(0)
  })

  it('adds a comment and a reply, lists, reads, edits and deletes them', async () => {
    const text = `root ${ts()}`
    const root = parse(await call(tools, 'add_comment', { taskId, body: `<p>${text}</p>` }))
    expect(root.body).toBe(`<p>${text}</p>`)
    const reply = parse(await call(tools, 'add_comment', { taskId, body: '<p>reply</p>', parentId: root.id }))
    expect(reply.parentId).toBe(root.id)

    const page = parse(await call(tools, 'list_comments', { taskId }))
    const listed = page.items.find((comment: { id: number }) => comment.id === root.id)
    expect(listed.replies.map((item: { id: number }) => item.id)).toEqual([reply.id])
    expect(page.nextAfterId).toBeNull()

    const around = parse(await call(tools, 'list_comments', { taskId, aroundId: reply.id, limit: 1 }))
    expect(around.items.map((comment: { id: number }) => comment.id)).toEqual([root.id])

    expect(parse(await call(tools, 'get_comment', { commentId: root.id })).replies).toHaveLength(1)

    const edited = parse(await call(tools, 'update_comment', { commentId: reply.id, body: '<p>edited</p>' }))
    expect(edited.body).toBe('<p>edited</p>')
    expect(edited.editedAt).not.toBeNull()

    expect(parse(await call(tools, 'delete_comment', { commentId: reply.id }))).toEqual({ success: true })
    expect(parse(await call(tools, 'get_comment', { commentId: root.id })).replies).toHaveLength(0)
  })

  it('pins a comment and marks it as a decision independently', async () => {
    const comment = parse(await call(tools, 'add_comment', { taskId, body: `<p>decide ${ts()}</p>` }))

    expect(parse(await call(tools, 'set_comment_pinned', { commentId: comment.id, pinned: true })).pinnedAt).not.toBeNull()
    expect(parse(await call(tools, 'set_comment_decision', { commentId: comment.id, decided: true })).decidedAt).not.toBeNull()

    const pinned = parse(await call(tools, 'list_pinned_comments', { taskId }))
    const decisions = parse(await call(tools, 'list_comment_decisions', { taskId }))
    expect(pinned.map((item: { id: number }) => item.id)).toContain(comment.id)
    expect(decisions.map((item: { id: number }) => item.id)).toContain(comment.id)

    expect(parse(await call(tools, 'set_comment_pinned', { commentId: comment.id, pinned: false })).pinnedAt).toBeNull()
    expect(parse(await call(tools, 'list_comment_decisions', { taskId })).map((item: { id: number }) => item.id)).toContain(comment.id)
    expect(parse(await call(tools, 'set_comment_decision', { commentId: comment.id, decided: false })).decidedAt).toBeNull()
  })

  it('follows, unfollows and marks the task comments as read', async () => {
    const comment = parse(await call(tools, 'add_comment', { taskId, body: `<p>read ${ts()}</p>` }))

    expect(parse(await call(tools, 'set_comment_task_state', { taskId, following: false })).following).toBe(false)
    expect(parse(await call(tools, 'set_comment_task_state', { taskId, following: true, read: true }))).toMatchObject({
      following: true,
      lastReadCommentId: comment.id,
    })
    expect(parse(await call(tools, 'get_comment_task_state', { taskId })).lastReadCommentId).toBe(comment.id)
  })

  it('lists the people who can be mentioned and keeps a mention of one of them', async () => {
    const people = parse(await call(tools, 'list_comment_mentionable', { taskId }))
    expect(people.length).toBeGreaterThan(0)
    const [person] = people

    const body = `<p><span data-type="mention" data-id="${person.userId}" data-label="x" class="mention">@x</span> look</p>`
    const comment = parse(await call(tools, 'add_comment', { taskId, body }))
    expect(comment.body).toContain(`data-id="${person.userId}"`)
    expect(comment.body).toContain(`@${person.name}`)
  })

  it('returns an error for a comment that does not exist', async () => {
    const result = await call(tools, 'get_comment', { commentId: 2147483000 })
    expect(result.isError).toBe(true)
  })
})
