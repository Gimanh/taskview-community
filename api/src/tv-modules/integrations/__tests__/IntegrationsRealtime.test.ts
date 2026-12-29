import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import nock from 'nock'
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas'

const repositoryMock = {
    fetchUnlinkedTasksBySourceUrls: vi.fn(),
    linkTaskToIssue: vi.fn(),
    fetchById: vi.fn(),
    fetchMappingsByIntegrationId: vi.fn(),
    fetchMappingByIssueNumber: vi.fn(),
    backfillSourceUrls: vi.fn(),
    updateTaskComplete: vi.fn(),
    updateMappingState: vi.fn(),
    updateTaskTitleAndNote: vi.fn(),
    updateTaskSourceUrl: vi.fn(),
    createTaskAndMapping: vi.fn(),
    createTasksAndMappingsBatch: vi.fn(),
    updateLastSyncedAt: vi.fn(),
}

vi.mock('../IntegrationsRepository', () => ({
    IntegrationsRepository: vi.fn(() => repositoryMock),
}))

const { IntegrationsManager } = await import('../IntegrationsManager')
const { eventBus } = await import('../../../core/EventBus')
const { encrypt } = await import('../../../utils/crypto')
type AppUserStub = ConstructorParameters<typeof IntegrationsManager>[0]

const GITHUB_API = 'https://api.github.com'
const SOURCE_URL = 'https://github.com/o/r/issues/7'

const integration = (overrides: Partial<IntegrationsSchemaTypeForSelect> = {}): IntegrationsSchemaTypeForSelect => ({
    id: 11,
    provider: 'github',
    authType: 'oauth',
    installationId: null,
    accessTokenEncrypted: encrypt('gh-token'),
    refreshTokenEncrypted: null,
    repoExternalId: null,
    repoFullName: 'o/r',
    projectId: 42,
    webhookId: null,
    webhookSecretEncrypted: null,
    isActive: true,
    lastSyncedAt: null,
    commentEvents: null,
    commentsOutboundEnabled: false,
    commentsOutboundDefaultOn: false,
    repoVisibility: null,
    syncLockedUntil: null,
    commentsSyncState: null,
    commentsSyncStartedAt: null,
    commentsSyncHeartbeatAt: null,
    commentsSyncFinishedAt: null,
    commentsSyncCursor: null,
    commentsSyncResult: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
})

const issue = { number: 7, title: 'Seven', body: null }
const synced: unknown[] = []
let manager: InstanceType<typeof IntegrationsManager>

beforeAll(() => {
    nock.disableNetConnect()
    Object.assign(process.env, { ENCRYPTION_KEY: 'ab'.repeat(32) })
    manager = new IntegrationsManager({ tasksManager: { repository: {} } } as unknown as AppUserStub)
    eventBus.on('integration.tasksSynced', (data) => { synced.push(data) })
})

beforeEach(() => {
    vi.clearAllMocks()
    synced.length = 0
    for (const fn of Object.values(repositoryMock)) fn.mockResolvedValue(true)
    repositoryMock.fetchMappingsByIntegrationId.mockResolvedValue([])
    repositoryMock.fetchUnlinkedTasksBySourceUrls.mockResolvedValue([])
    repositoryMock.fetchMappingByIssueNumber.mockResolvedValue(undefined)
})

afterEach(() => {
    expect(nock.pendingMocks()).toEqual([])
    nock.cleanAll()
})

describe('issue events', () => {
    it('announces the task created for an opened issue in every connected project', async () => {
        repositoryMock.createTaskAndMapping
            .mockResolvedValueOnce({ id: 1, taskId: 501 })
            .mockResolvedValueOnce({ id: 2, taskId: 502 })

        await manager.applyIssueEvent({
            integrations: [integration(), integration({ id: 12, projectId: 43 })],
            action: 'opened',
            sourceUrl: SOURCE_URL,
            issue,
        })

        expect(synced).toEqual([
            { goalId: 42, taskIds: [501], kind: 'created' },
            { goalId: 43, taskIds: [502], kind: 'created' },
        ])
    })

    it('stays silent when the issue already has a task or the task could not be stored', async () => {
        repositoryMock.fetchMappingByIssueNumber.mockResolvedValueOnce({ id: 1, taskId: 501 })
        await manager.applyIssueEvent({ integrations: [integration()], action: 'opened', sourceUrl: SOURCE_URL, issue })

        repositoryMock.createTaskAndMapping.mockResolvedValueOnce(false)
        await manager.applyIssueEvent({ integrations: [integration()], action: 'opened', sourceUrl: SOURCE_URL, issue })

        expect(synced).toEqual([])
    })

    it('re-links a task left by an earlier integration instead of creating a second one', async () => {
        repositoryMock.fetchUnlinkedTasksBySourceUrls.mockResolvedValue([{ id: 77, sourceUrl: SOURCE_URL }, { id: 99, sourceUrl: SOURCE_URL }])

        await manager.applyIssueEvent({ integrations: [integration()], action: 'opened', sourceUrl: SOURCE_URL, issue })

        expect(repositoryMock.fetchUnlinkedTasksBySourceUrls).toHaveBeenCalledWith({ goalId: 42, sourceUrls: [SOURCE_URL] })
        expect(repositoryMock.linkTaskToIssue).toHaveBeenCalledWith({ integrationId: 11, taskId: 77, issueNumber: 7, issueState: 'open' })
        expect(repositoryMock.createTaskAndMapping).not.toHaveBeenCalled()
        expect(synced).toEqual([{ goalId: 42, taskIds: [77], kind: 'updated' }])
    })

    it.each(['edited', 'closed', 'reopened'] as const)('announces an update when the issue is %s', async (action) => {
        repositoryMock.fetchMappingByIssueNumber.mockResolvedValue({ id: 1, taskId: 501 })

        await manager.applyIssueEvent({ integrations: [integration()], action, sourceUrl: SOURCE_URL, issue })

        expect(synced).toEqual([{ goalId: 42, taskIds: [501], kind: 'updated' }])
    })

    it('ignores an update for an issue without a task and an action it does not handle', async () => {
        await manager.applyIssueEvent({ integrations: [integration()], action: 'closed', sourceUrl: SOURCE_URL, issue })
        await manager.applyIssueEvent({ integrations: [integration()], action: null, sourceUrl: SOURCE_URL, issue })

        expect(synced).toEqual([])
        expect(repositoryMock.createTaskAndMapping).not.toHaveBeenCalled()
    })
})

describe('sync', () => {
    it('announces the tasks it updated and the ones it created', async () => {
        repositoryMock.fetchById.mockResolvedValue(integration())
        repositoryMock.fetchMappingsByIntegrationId
            .mockResolvedValueOnce([{ id: 1, taskId: 501, issueNumber: 1, issueState: 'open' }])
            .mockResolvedValueOnce([
                { id: 1, taskId: 501, issueNumber: 1, issueState: 'open' },
                { id: 2, taskId: 502, issueNumber: 2, issueState: 'open' },
            ])
        repositoryMock.createTasksAndMappingsBatch.mockImplementation(async (items: unknown[]) => items.length)
        nock(GITHUB_API).get('/repos/o/r/issues').query(true).reply(200, [
            { number: 2, title: 'Two', body: null, state: 'open', html_url: '' },
            { number: 1, title: 'One', body: null, state: 'closed', html_url: '' },
        ])

        expect(await manager.syncIssues(11)).toBe(1)

        expect(synced).toEqual([
            { goalId: 42, taskIds: [501], kind: 'updated' },
            { goalId: 42, taskIds: [502], kind: 'created' },
        ])
    })

    it('stays silent when nothing changed', async () => {
        repositoryMock.fetchById.mockResolvedValue(integration())
        repositoryMock.createTasksAndMappingsBatch.mockResolvedValue(0)
        nock(GITHUB_API).get('/repos/o/r/issues').query(true).reply(200, [])

        expect(await manager.syncIssues(11)).toBe(0)
        expect(synced).toEqual([])
    })
})
