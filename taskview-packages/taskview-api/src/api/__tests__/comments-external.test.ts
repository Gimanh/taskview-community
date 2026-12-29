import type { TvApi } from '@/tv'
import type { TvComment, TvCommentExternal, TvCommentOutbound, TvTaskCommentsExternal } from '@/api/comments.types'
import type { IntegrationItem } from '@/api/integrations.types'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initApi } from './init-api'
import { openTestDb } from './test-db'

describe('Comments synced with the linked issue', () => {
  let owner: TvApi
  let db: Client
  let goalId: number
  let linkedTaskId: number
  let unlinkedTaskId: number
  let integrationId: number
  let ownerId: number
  const stamp = Date.now()

  beforeAll(async () => {
    const init = await initApi()
    owner = init.$tvApi
    db = await openTestDb()
    ownerId = (await db.query<{ id: number }>('SELECT id FROM tv_auth.users WHERE email = $1', [init.user1Email])).rows[0].id

    const goal = await owner.goals.createGoal({ name: `comments-external-${stamp}` })
    goalId = goal!.id!
    linkedTaskId = (await owner.tasks.createTask({ goalId, description: 'linked' }))!.id
    unlinkedTaskId = (await owner.tasks.createTask({ goalId, description: 'unlinked' }))!.id

    const integration = await db.query<{ id: number }>(
      `INSERT INTO tasks.integrations (provider, project_id, repo_full_name, is_active, auth_type, comments_outbound_enabled)
       VALUES ('github', $1, $2, true, 'oauth', true) RETURNING id`,
      [goalId, `client-it/repo-${stamp}`],
    )
    integrationId = integration.rows[0].id
    await db.query('INSERT INTO tasks.integration_task_map (integration_id, task_id, issue_number, issue_state) VALUES ($1, $2, 1, $3)', [integrationId, linkedTaskId, 'open'])
  })

  afterAll(async () => {
    await db.query('DELETE FROM tasks.integrations WHERE project_id = $1', [goalId])
    await owner.goals.deleteGoal(goalId).catch(() => {})
    await db.end()
  })

  async function importedRow(providerCommentId: string): Promise<number> {
    const result = await db.query<{ id: number }>(
      `INSERT INTO tv_comments.comments (task_id, body, body_text, origin, provider, provider_comment_id, external_login, external_avatar_url, external_url)
       VALUES ($1, '<p>from github</p>', 'from github', 'provider', 'github', $2, 'octocat', 'https://avatars.githubusercontent.com/u/1', $3) RETURNING id`,
      [linkedTaskId, providerCommentId, `https://github.com/client-it/repo-${stamp}/issues/1#issuecomment-${providerCommentId}`],
    )
    return result.rows[0].id
  }

  const find = async (id: number): Promise<TvComment> => {
    const page = await owner.comments.list({ taskId: linkedTaskId, limit: 50 })
    return page.items.find((item) => item.id === id)!
  }

  it('T-320 returns imported comments with their external author and posted ones with their delivery', async () => {
    const importedId = await importedRow(`1${stamp % 100000}`)
    const posted = await db.query<{ id: number }>(
      `INSERT INTO tv_comments.comments (task_id, author_id, body, body_text, origin, provider, provider_comment_id, external_url, outbound_status, outbound_integration_id)
       VALUES ($1, $2, '<p>ours</p>', 'ours', 'taskview', 'github', $3, $4, 'posted', $5) RETURNING id`,
      [linkedTaskId, ownerId, `2${stamp % 100000}`, 'https://github.com/o/r/issues/1#issuecomment-2', integrationId],
    )

    const imported = await find(importedId)
    const external: TvCommentExternal | null = imported.external
    expect(Object.keys(external!).sort()).toEqual(['avatarUrl', 'login', 'provider', 'truncated', 'url'])
    expect(external).toMatchObject({ provider: 'github', login: 'octocat', truncated: false })
    expect(typeof external!.url).toBe('string')
    expect(imported.outbound).toBeNull()
    expect(imported.author).toBeNull()

    const outbound: TvCommentOutbound | null = (await find(posted.rows[0].id)).outbound
    expect(outbound).toEqual({ provider: 'github', status: 'posted', url: 'https://github.com/o/r/issues/1#issuecomment-2', error: null, deleteFollows: false })
  })

  it('T-321 refuses to edit or delete an imported comment and names the provider', async () => {
    const id = await importedRow(`3${stamp % 100000}`)
    const refusal = { response: { status: 409, data: 'This comment is synced from GitHub: edit or delete it there' } }
    await expect(owner.comments.update({ commentId: id, body: '<p>x</p>' })).rejects.toMatchObject(refusal)
    await expect(owner.comments.remove(id)).rejects.toMatchObject(refusal)
  })

  it('T-322 replies to, pins and marks an imported comment as a decision', async () => {
    const id = await importedRow(`4${stamp % 100000}`)
    const reply = await owner.comments.create({ taskId: linkedTaskId, body: '<p>reply</p>', parentId: id })
    expect(reply).toMatchObject({ parentId: id, external: null, outbound: null })
    expect((await owner.comments.setPinned({ commentId: id, pinned: true })).pinnedAt).not.toBeNull()
    expect((await owner.comments.setDecision({ commentId: id, decided: true })).decidedAt).not.toBeNull()
  })

  it('T-323 answers null for an unlinked task and unavailable for a linked one without credentials', async () => {
    expect(await owner.comments.external(unlinkedTaskId)).toBeNull()
    const info: TvTaskCommentsExternal | null = await owner.comments.external(linkedTaskId)
    expect(info).toMatchObject({ provider: 'github', canSync: false, reconcile: 'unavailable', sending: { enabled: true } })
  })

  it('T-324 refuses the sync of an unlinked task and a retry of a native comment', async () => {
    await expect(owner.comments.syncExternal(unlinkedTaskId)).rejects.toMatchObject({ response: { status: 409 } })
    const native = await owner.comments.create({ taskId: unlinkedTaskId, body: '<p>native</p>' })
    await expect(owner.comments.retryExternal(native.id)).rejects.toMatchObject({ response: { status: 409 } })
  })

  it('T-325 sends the flag: posting from an unlinked task is refused', async () => {
    await expect(owner.comments.create({ taskId: unlinkedTaskId, body: '<p>x</p>', postExternal: true })).rejects.toMatchObject({ response: { status: 409 } })
    const plain = await owner.comments.create({ taskId: unlinkedTaskId, body: '<p>x</p>', postExternal: false })
    expect(plain.outbound).toBeNull()
  })

  it('T-326 refuses to sync a turned-off integration and settings without a field; turns sending on without a token', async () => {
    const off = await db.query<{ id: number }>(
      `INSERT INTO tasks.integrations (provider, project_id, repo_full_name, is_active, auth_type) VALUES ('github', $1, $2, false, 'oauth') RETURNING id`,
      [goalId, `client-it/off-${stamp}`],
    )
    await expect(owner.integrations.syncIntegration(off.rows[0].id)).rejects.toMatchObject({ response: { status: 409 } })
    await expect(owner.integrations.updateCommentSettings({ integrationId: off.rows[0].id })).rejects.toMatchObject({ response: { status: 400 } })

    const item = await owner.integrations.updateCommentSettings({ integrationId, composerDefaultOn: true })
    expect(item.commentSettings).toEqual({ sendComments: true, composerDefaultOn: true })
  })

  it('T-327 lists integrations with the comment fields', async () => {
    const items: IntegrationItem[] = await owner.integrations.fetchIntegrations(goalId)
    const item = items.find((i) => i.id === integrationId)!
    expect(item).toHaveProperty('commentEvents')
    expect(item).toHaveProperty('repoVisibility')
    expect(Object.keys(item.commentSettings).sort()).toEqual(['composerDefaultOn', 'sendComments'])
    expect(item.commentSync).toMatchObject({ state: null, issuesDone: 0 })
  })
})
