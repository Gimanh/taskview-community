import { AxiosError, AxiosHeaders } from 'axios'
import { describe, it, expect, vi } from 'vitest'
import { registerCommentsTools } from '../tools/comments.js'
import { mockServer, mockApi, apiReturn, apiThrow, findTool, ts } from './setup.js'

describe('comments tools', () => {
  it('registers all comment tools', () => {
    const { server, tools } = mockServer()
    registerCommentsTools(server, mockApi())

    expect(tools.map((t) => t.name)).toEqual([
      'get_comments_config',
      'list_comments',
      'get_comment',
      'add_comment',
      'update_comment',
      'delete_comment',
      'list_pinned_comments',
      'set_comment_pinned',
      'list_comment_decisions',
      'set_comment_decision',
      'get_comment_task_state',
      'set_comment_task_state',
      'list_comment_mentionable',
    ])
  })

  it('list_comments passes the task and the cursor through', async () => {
    const { server, tools } = mockServer()
    const list = vi.fn().mockResolvedValue({ items: [{ id: 5, body: `<p>${ts()}</p>` }], nextBeforeId: null, nextAfterId: null })
    registerCommentsTools(server, mockApi({ comments: { list } }))

    const result = await findTool(tools, 'list_comments').cb({ taskId: 7, aroundId: 5, limit: 10 })
    expect(list).toHaveBeenCalledWith({ taskId: 7, aroundId: 5, limit: 10 })
    expect(JSON.parse(result.content[0].text).items[0].id).toBe(5)
  })

  it('add_comment sends the body, the parent and the files', async () => {
    const { server, tools } = mockServer()
    const body = `<p>reply ${ts()}</p>`
    const create = vi.fn().mockResolvedValue({ id: 9, parentId: 3, body })
    registerCommentsTools(server, mockApi({ comments: { create } }))

    const args = { taskId: 7, body, parentId: 3, fileIds: ['7f1c0c5e-6a52-4a0e-9a57-0d3a3c1b2a10'] }
    const result = await findTool(tools, 'add_comment').cb(args)
    expect(create).toHaveBeenCalledWith(args)
    expect(result.content[0].text).toContain(body)
  })

  it('update_comment leaves the attachments alone when fileIds is omitted', async () => {
    const { server, tools } = mockServer()
    const update = vi.fn().mockResolvedValue({ id: 9 })
    registerCommentsTools(server, mockApi({ comments: { update } }))

    await findTool(tools, 'update_comment').cb({ commentId: 9, body: '<p>edited</p>' })
    expect(update).toHaveBeenCalledWith({ commentId: 9, body: '<p>edited</p>' })
  })

  it('delete_comment reports success', async () => {
    const { server, tools } = mockServer()
    const remove = vi.fn().mockResolvedValue(null)
    registerCommentsTools(server, mockApi({ comments: { remove } }))

    const result = await findTool(tools, 'delete_comment').cb({ commentId: 9 })
    expect(remove).toHaveBeenCalledWith(9)
    expect(JSON.parse(result.content[0].text)).toEqual({ success: true })
  })

  it('set_comment_pinned and set_comment_decision pass the flag', async () => {
    const { server, tools } = mockServer()
    const setPinned = vi.fn().mockResolvedValue({ commentId: 9, pinnedAt: '2026-12-01T10:00:00.000Z' })
    const setDecision = vi.fn().mockResolvedValue({ commentId: 9, decidedAt: null })
    registerCommentsTools(server, mockApi({ comments: { setPinned, setDecision } }))

    await findTool(tools, 'set_comment_pinned').cb({ commentId: 9, pinned: true })
    const result = await findTool(tools, 'set_comment_decision').cb({ commentId: 9, decided: false })
    expect(setPinned).toHaveBeenCalledWith({ commentId: 9, pinned: true })
    expect(setDecision).toHaveBeenCalledWith({ commentId: 9, decided: false })
    expect(JSON.parse(result.content[0].text).decidedAt).toBeNull()
  })

  it('list tools return what the API returns', async () => {
    const { server, tools } = mockServer()
    const name = `person ${ts()}`
    registerCommentsTools(server, mockApi({
      comments: {
        pinned: apiReturn([{ id: 1 }]),
        decisions: apiReturn([{ id: 2 }]),
        mentionable: apiReturn([{ userId: 4, name }]),
        taskState: apiReturn({ following: true, lastReadCommentId: 2 }),
        config: apiReturn({ maxBodyLength: 5000, maxFiles: 5 }),
        getById: apiReturn({ id: 3, replies: [] }),
      },
    }))

    expect(JSON.parse((await findTool(tools, 'list_pinned_comments').cb({ taskId: 7 })).content[0].text)).toEqual([{ id: 1 }])
    expect(JSON.parse((await findTool(tools, 'list_comment_decisions').cb({ taskId: 7 })).content[0].text)).toEqual([{ id: 2 }])
    expect((await findTool(tools, 'list_comment_mentionable').cb({ taskId: 7 })).content[0].text).toContain(name)
    expect(JSON.parse((await findTool(tools, 'get_comment_task_state').cb({ taskId: 7 })).content[0].text).following).toBe(true)
    expect(JSON.parse((await findTool(tools, 'get_comments_config').cb({})).content[0].text).maxFiles).toBe(5)
    expect(JSON.parse((await findTool(tools, 'get_comment').cb({ commentId: 3 })).content[0].text).id).toBe(3)
  })

  it('set_comment_task_state refuses a call that changes nothing', async () => {
    const { server, tools } = mockServer()
    const setTaskState = vi.fn().mockResolvedValue({ following: false, lastReadCommentId: null })
    registerCommentsTools(server, mockApi({ comments: { setTaskState } }))

    expect((await findTool(tools, 'set_comment_task_state').cb({ taskId: 7 })).isError).toBe(true)
    expect(setTaskState).not.toHaveBeenCalled()

    await findTool(tools, 'set_comment_task_state').cb({ taskId: 7, following: false })
    expect(setTaskState).toHaveBeenCalledWith({ taskId: 7, following: false })
  })

  it('handles API errors gracefully', async () => {
    const { server, tools } = mockServer()
    const message = `Forbidden ${ts()}`
    registerCommentsTools(server, mockApi({ comments: { create: apiThrow(message) } }))

    const result = await findTool(tools, 'add_comment').cb({ taskId: 7, body: '<p>x</p>' })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(message)
  })
})

describe('comments tools: comments synced with a git provider', () => {
  const ALLOWED_TAGS = 'Comment text as HTML: <p>, <br>, <strong>, <em>, <u>, <s>, <code>, <pre>, <blockquote>, <ul>, <ol>, <li>, <a href>. '
    + 'Mention a person with <span data-type="mention" data-id="USER_ID" data-label="name" class="mention">@name</span>, '
    + 'taking USER_ID from list_comment_mentionable'

  const httpError = (status: number, data: string) =>
    new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', undefined, undefined, {
      status, statusText: '', data, headers: {}, config: { headers: new AxiosHeaders() },
    })

  const registered = () => {
    const { server, tools } = mockServer()
    registerCommentsTools(server, mockApi())
    return tools
  }

  it('T-330 explains external and outbound in the read tools', () => {
    const tools = registered()
    for (const name of ['list_comments', 'get_comment']) {
      const description = findTool(tools, name).config.description ?? ''
      expect(description, name).toContain('external')
      expect(description, name).toContain('outbound')
      expect(description, name).toMatch(/untrusted/i)
    }
  })

  it('T-330 says synced comments cannot be changed and that a sent comment changes on the provider too', () => {
    const tools = registered()
    for (const name of ['update_comment', 'delete_comment']) {
      const description = findTool(tools, name).config.description ?? ''
      expect(description, name).toMatch(/synced/i)
      expect(description, name).toMatch(/cannot|can't|can not/i)
      expect(description, name).toMatch(/provider|GitHub|GitLab|Gitea/)
    }
  })

  it('T-330 says comments added through MCP stay in TaskView and offers no flag to post them', () => {
    const tool = findTool(registered(), 'add_comment')
    expect(tool.config.description).toMatch(/stays? in TaskView/i)
    expect(Object.keys(tool.config.inputSchema ?? {}).sort()).toEqual(['body', 'fileIds', 'parentId', 'taskId'])
  })

  it('T-331 hands the refusal texts of the API to the agent', async () => {
    const { server, tools } = mockServer()
    const synced = 'This comment is synced from GitLab: edit or delete it there'
    const lost = 'You can no longer update the copy on GitHub'
    registerCommentsTools(server, mockApi({
      comments: {
        update: () => Promise.reject(httpError(409, synced)),
        remove: () => Promise.reject(httpError(403, lost)),
      },
    }))

    const updated = await findTool(tools, 'update_comment').cb({ commentId: 9, body: '<p>x</p>' })
    expect(updated.isError).toBe(true)
    expect(updated.content[0].text).toContain(synced)
    const removed = await findTool(tools, 'delete_comment').cb({ commentId: 9 })
    expect(removed.isError).toBe(true)
    expect(removed.content[0].text).toContain(lost)
  })

  it('T-332 passes external and outbound through unchanged', async () => {
    const { server, tools } = mockServer()
    const external = { provider: 'github', login: 'octocat', avatarUrl: null, url: 'https://github.com/o/r/issues/1#issuecomment-1', truncated: false }
    const outbound = { provider: 'gitea', status: 'posted', url: 'https://gitea.com/o/r/issues/1#issuecomment-2', error: null, deleteFollows: true }
    const list = vi.fn().mockResolvedValue({ items: [{ id: 1, external, outbound: null }, { id: 2, external: null, outbound }], nextBeforeId: null, nextAfterId: null })
    registerCommentsTools(server, mockApi({ comments: { list } }))

    const result = JSON.parse((await findTool(tools, 'list_comments').cb({ taskId: 7 })).content[0].text)
    expect(result.items[0].external).toEqual(external)
    expect(result.items[1].outbound).toEqual(outbound)
  })

  it('T-333 keeps the allowed tags of a comment body as they are', () => {
    const tool = findTool(registered(), 'add_comment')
    const body = (tool.config.inputSchema as Record<string, { description?: string }>).body
    expect(body.description).toBe(ALLOWED_TAGS)
  })
})
