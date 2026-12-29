import { and, asc, count, eq, gt, inArray, lt, ne, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { GoalsSchema, IntegrationsSchema, IntegrationTaskMapSchema, OrganizationsSchema, TasksSchema, UsersSchema, type IntegrationsSchemaTypeForSelect, type IntegrationTaskMapSchemaTypeForSelect } from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import { callWithCatch } from '../../utils/helpers';
import {
    INTEGRATIONS_COMMENT_SYNC_STALE_MS,
    type IntegrationPublicRow,
    type IntegrationsClaimArgs,
    type IntegrationsCommentEventsArgs,
    type IntegrationsCommentSettingsUpdate,
    type IntegrationsCommentSyncFinishArgs,
    type IntegrationsCommentSyncProgressArgs,
    type IntegrationsCommentSyncRunArgs,
    type IntegrationsJobMappingsArgs,
    type IntegrationsManualRetry,
    type IntegrationsMappedIssueArgs,
    type IntegrationsMappedTask,
    type IntegrationsStartCommentSyncArgs,
    type IntegrationsUpdateRepoArgs,
    type IntegrationsUpdateWebhookArgs,
    type IntegrationsVisibilityArgs,
} from './types';
import type {
    GitHubAppInstallationRepoArgs,
    GitHubAppInstallationReposArgs,
    IntegrationPublic,
    IntegrationsArgAdd,
    IntegrationsArgDelete,
    IntegrationsArgToggle,
    IntegrationsConnectGitHubAppRepoArgs,
    IntegrationsCreateWithTokenArgs,
    IntegrationsLinkTaskArgs,
    IntegrationsUnlinkedTask,
    IntegrationsUnlinkedTasksArgs,
    IntegrationsSwitchToGitHubAppArgs,
} from './types';
import { TasksRepository } from '../tasks/TasksRepository';

export class IntegrationsRepository {
    private readonly db: Database;

    private readonly publicColumns = {
        id: IntegrationsSchema.id,
        provider: IntegrationsSchema.provider,
        authType: IntegrationsSchema.authType,
        repoFullName: IntegrationsSchema.repoFullName,
        repoExternalId: IntegrationsSchema.repoExternalId,
        projectId: IntegrationsSchema.projectId,
        isActive: IntegrationsSchema.isActive,
        createdAt: IntegrationsSchema.createdAt,
        updatedAt: IntegrationsSchema.updatedAt,
        commentEvents: IntegrationsSchema.commentEvents,
        commentsOutboundEnabled: IntegrationsSchema.commentsOutboundEnabled,
        commentsOutboundDefaultOn: IntegrationsSchema.commentsOutboundDefaultOn,
        repoVisibility: IntegrationsSchema.repoVisibility,
        commentsSyncState: IntegrationsSchema.commentsSyncState,
        commentsSyncStartedAt: IntegrationsSchema.commentsSyncStartedAt,
        commentsSyncHeartbeatAt: IntegrationsSchema.commentsSyncHeartbeatAt,
        commentsSyncFinishedAt: IntegrationsSchema.commentsSyncFinishedAt,
        commentsSyncResult: IntegrationsSchema.commentsSyncResult,
    };
    // Longer than a job run's whole budget, so a reconcile inside a run never loses its lease midway
    private static readonly LEASE_MS = 6 * 60 * 1000;
    static readonly JOB_RUN_LEASE_MS = 6 * 60 * 1000;
    private static readonly THROTTLE_MS: Record<'open' | 'manual', number> = { open: 10 * 60 * 1000, manual: 60 * 1000 };

    constructor() {
        this.db = Database.getInstance();
    }

    async create(data: IntegrationsArgAdd): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.insert(IntegrationsSchema).values({
                provider: data.provider,
                repoFullName: data.repoFullName,
                projectId: data.projectId,
            }).returning(this.publicColumns)
        );
        if (!result) return false;
        return this.toPublic(result[0]);
    }

    async delete(data: IntegrationsArgDelete): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.delete(IntegrationsSchema).where(eq(IntegrationsSchema.id, data.id))
        );
        if (!result) return false;
        return !!(result?.rowCount && result.rowCount > 0);
    }

    async toggle(data: IntegrationsArgToggle): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ isActive: data.isActive, updatedAt: new Date() })
                .where(eq(IntegrationsSchema.id, data.id))
                .returning(this.publicColumns)
        );
        if (!result || result.length === 0) return false;
        return this.toPublic(result[0]);
    }

    async fetchByProjectId(projectId: number): Promise<IntegrationPublic[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select(this.publicColumns).from(IntegrationsSchema)
                .where(eq(IntegrationsSchema.projectId, projectId))
        );
        if (!result) return [];
        return result.map((row) => this.toPublic(row));
    }

    async fetchById(id: number): Promise<IntegrationsSchemaTypeForSelect | undefined> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationsSchema)
                .where(eq(IntegrationsSchema.id, id))
        );
        if (!result || result.length === 0) return undefined;
        return result[0];
    }

    async createWithToken(args: IntegrationsCreateWithTokenArgs): Promise<IntegrationsSchemaTypeForSelect | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.insert(IntegrationsSchema).values({
                provider: args.provider,
                authType: args.authType,
                projectId: args.projectId,
                accessTokenEncrypted: args.accessTokenEncrypted,
                refreshTokenEncrypted: args.refreshTokenEncrypted,
            }).returning()
        );
        if (!result) return false;
        return result[0];
    }

    async existsRepoInProject(projectId: number, repoFullName: string, excludeIntegrationId?: number): Promise<boolean> {
        const conditions = [
            eq(IntegrationsSchema.projectId, projectId),
            eq(IntegrationsSchema.repoFullName, repoFullName),
        ];
        if (excludeIntegrationId) {
            conditions.push(ne(IntegrationsSchema.id, excludeIntegrationId));
        }
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select({ id: IntegrationsSchema.id }).from(IntegrationsSchema)
                .where(and(...conditions))
        );
        return !!result && result.length > 0;
    }

    async updateRepo(data: IntegrationsUpdateRepoArgs): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    repoFullName: data.repoFullName,
                    repoExternalId: data.repoExternalId,
                    repoVisibility: data.repoVisibility,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(IntegrationsSchema.id, data.integrationId),
                        eq(IntegrationsSchema.authType, 'oauth'),
                        isNull(IntegrationsSchema.repoFullName),
                    )
                )
                .returning(this.publicColumns)
        );
        if (!result || result.length === 0) return false;
        return this.toPublic(result[0]);
    }

    async connectGitHubAppRepo(args: IntegrationsConnectGitHubAppRepoArgs): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    repoFullName: args.repoFullName,
                    repoExternalId: args.repoExternalId,
                    installationId: args.installationId,
                    repoVisibility: args.repoVisibility,
                    accessTokenEncrypted: null,
                    refreshTokenEncrypted: null,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(IntegrationsSchema.id, args.integrationId),
                        eq(IntegrationsSchema.authType, 'github_app'),
                        isNull(IntegrationsSchema.installationId),
                    )
                )
                .returning(this.publicColumns)
        );
        if (!result || result.length === 0) return false;
        return this.toPublic(result[0]);
    }

    async switchToGitHubApp(args: IntegrationsSwitchToGitHubAppArgs): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    authType: 'github_app',
                    installationId: args.installationId,
                    repoFullName: args.repoFullName,
                    repoExternalId: args.repoExternalId,
                    accessTokenEncrypted: null,
                    refreshTokenEncrypted: null,
                    webhookId: null,
                    webhookSecretEncrypted: null,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(IntegrationsSchema.id, args.integrationId),
                        eq(IntegrationsSchema.provider, 'github'),
                        eq(IntegrationsSchema.authType, 'oauth'),
                    )
                )
                .returning({ id: IntegrationsSchema.id })
        );
        return !!result && result.length > 0;
    }

    async fetchOtherGitHubOAuthTokens(excludeIntegrationId: number): Promise<string[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select({ token: IntegrationsSchema.accessTokenEncrypted }).from(IntegrationsSchema)
                .where(
                    and(
                        eq(IntegrationsSchema.provider, 'github'),
                        eq(IntegrationsSchema.authType, 'oauth'),
                        ne(IntegrationsSchema.id, excludeIntegrationId),
                        isNotNull(IntegrationsSchema.accessTokenEncrypted),
                    )
                )
        );
        return (result ?? []).map((row) => row.token as string);
    }

    async fetchActiveGitHubAppByRepo(args: GitHubAppInstallationRepoArgs): Promise<IntegrationsSchemaTypeForSelect[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationsSchema)
                .where(
                    and(
                        eq(IntegrationsSchema.authType, 'github_app'),
                        eq(IntegrationsSchema.installationId, args.installationId),
                        eq(IntegrationsSchema.repoExternalId, args.repoExternalId),
                        eq(IntegrationsSchema.isActive, true),
                    )
                )
        );
        return result || [];
    }

    async deactivateByInstallation(installationId: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ isActive: false, updatedAt: new Date() })
                .where(
                    and(
                        eq(IntegrationsSchema.authType, 'github_app'),
                        eq(IntegrationsSchema.installationId, installationId),
                    )
                )
        );
        return !!result;
    }

    async deactivateByInstallationRepos(args: GitHubAppInstallationReposArgs): Promise<boolean> {
        if (args.repoExternalIds.length === 0) return true;
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ isActive: false, updatedAt: new Date() })
                .where(
                    and(
                        eq(IntegrationsSchema.authType, 'github_app'),
                        eq(IntegrationsSchema.installationId, args.installationId),
                        inArray(IntegrationsSchema.repoExternalId, args.repoExternalIds),
                    )
                )
        );
        return !!result;
    }

    async createTaskAndMapping(
        goalId: number,
        description: string,
        integrationId: number,
        issueNumber: number,
        issueState: string,
        note?: string | null,
        complete?: boolean,
        sourceUrl?: string | null,
    ): Promise<IntegrationTaskMapSchemaTypeForSelect | false> {
        const tasksRepo = new TasksRepository();

        const result = await callWithCatch(() => this.db.dbDrizzle.transaction(async (tx) => {
            const kanbanOrder = await tasksRepo.takeTopPlace({ tx, goalId });
            const [task] = await tx.insert(TasksSchema).values({
                goalId,
                description,
                complete: complete ?? false,
                note: note || null,
                kanbanOrder,
                sourceUrl: sourceUrl || null,
            }).returning();
            const [mapping] = await tx.insert(IntegrationTaskMapSchema).values({
                integrationId,
                taskId: task.id,
                issueNumber,
                issueState,
            }).returning();
            return mapping;
        }));
        if (!result) return false;
        return result;
    }

    async fetchUnlinkedTasksBySourceUrls(args: IntegrationsUnlinkedTasksArgs): Promise<IntegrationsUnlinkedTask[]> {
        const found: IntegrationsUnlinkedTask[] = [];
        const CHUNK_SIZE = 500;

        for (let i = 0; i < args.sourceUrls.length; i += CHUNK_SIZE) {
            const chunk = args.sourceUrls.slice(i, i + CHUNK_SIZE);
            const rows = await callWithCatch(() =>
                this.db.dbDrizzle
                    .select({ id: TasksSchema.id, sourceUrl: TasksSchema.sourceUrl })
                    .from(TasksSchema)
                    .leftJoin(IntegrationTaskMapSchema, eq(IntegrationTaskMapSchema.taskId, TasksSchema.id))
                    .where(
                        and(
                            eq(TasksSchema.goalId, args.goalId),
                            inArray(TasksSchema.sourceUrl, chunk),
                            isNull(IntegrationTaskMapSchema.id),
                        )
                    )
                    .orderBy(TasksSchema.id)
            );
            if (rows) found.push(...rows);
        }

        return found;
    }

    async linkTaskToIssue(args: IntegrationsLinkTaskArgs): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.insert(IntegrationTaskMapSchema).values({
                integrationId: args.integrationId,
                taskId: args.taskId,
                issueNumber: args.issueNumber,
                issueState: args.issueState,
            }).onConflictDoNothing().returning({ id: IntegrationTaskMapSchema.id })
        );
        return !!result && result.length > 0;
    }

    async fetchMappingsByIntegrationId(integrationId: number): Promise<IntegrationTaskMapSchemaTypeForSelect[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationTaskMapSchema)
                .where(eq(IntegrationTaskMapSchema.integrationId, integrationId))
        );
        if (!result) return [];
        return result;
    }

    async updateTokens(integrationId: number, accessTokenEncrypted: string, refreshTokenEncrypted: string | null): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ accessTokenEncrypted, refreshTokenEncrypted, updatedAt: new Date() })
                .where(eq(IntegrationsSchema.id, integrationId))
        );
        return !!result;
    }

    async updateWebhook(args: IntegrationsUpdateWebhookArgs): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    webhookId: args.webhookId,
                    webhookSecretEncrypted: args.webhookSecretEncrypted,
                    commentEvents: args.commentEvents,
                    updatedAt: new Date(),
                })
                .where(eq(IntegrationsSchema.id, args.integrationId))
        );
        return !!result;
    }

    async fetchAllActiveByRepoFullName(repoFullName: string): Promise<IntegrationsSchemaTypeForSelect[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationsSchema)
                .where(
                    and(
                        eq(IntegrationsSchema.repoFullName, repoFullName),
                        eq(IntegrationsSchema.isActive, true),
                    )
                )
        );
        return result || [];
    }

    async fetchAllActiveByRepoExternalId(repoExternalId: string): Promise<IntegrationsSchemaTypeForSelect[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationsSchema)
                .where(
                    and(
                        eq(IntegrationsSchema.repoExternalId, repoExternalId),
                        eq(IntegrationsSchema.isActive, true),
                    )
                )
        );
        return result || [];
    }

    async fetchMappingByIssueNumber(integrationId: number, issueNumber: number): Promise<IntegrationTaskMapSchemaTypeForSelect | undefined> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select().from(IntegrationTaskMapSchema)
                .where(
                    and(
                        eq(IntegrationTaskMapSchema.integrationId, integrationId),
                        eq(IntegrationTaskMapSchema.issueNumber, issueNumber),
                    )
                )
        );
        if (!result || result.length === 0) return undefined;
        return result[0];
    }

    /** Which of the given tasks are linked to an issue of an integration, in one query. */
    async fetchMappedTaskIds(taskIds: number[]): Promise<number[]> {
        if (taskIds.length === 0) return [];
        const rows = await callWithCatch(() =>
            this.db.dbDrizzle
                .select({ taskId: IntegrationTaskMapSchema.taskId })
                .from(IntegrationTaskMapSchema)
                .where(inArray(IntegrationTaskMapSchema.taskId, taskIds))
        );
        return (rows ?? []).map((row) => row.taskId);
    }

    async fetchMappingByTaskId(taskId: number): Promise<(IntegrationTaskMapSchemaTypeForSelect & { integration: IntegrationsSchemaTypeForSelect }) | undefined> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle
                .select()
                .from(IntegrationTaskMapSchema)
                .innerJoin(IntegrationsSchema, eq(IntegrationTaskMapSchema.integrationId, IntegrationsSchema.id))
                .where(eq(IntegrationTaskMapSchema.taskId, taskId))
        );
        if (!result || result.length === 0) return undefined;
        return {
            ...result[0].integration_task_map,
            integration: result[0].integrations,
        };
    }

    async updateTaskComplete(taskId: number, complete: boolean): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(TasksSchema)
                .set({ complete })
                .where(eq(TasksSchema.id, taskId))
        );
        return !!result;
    }

    async updateTaskTitleAndNote(taskId: number, description: string, note: string | null): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(TasksSchema)
                .set({ description, note })
                .where(eq(TasksSchema.id, taskId))
        );
        return !!result;
    }

    async updateTaskSourceUrl(taskId: number, sourceUrl: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(TasksSchema)
                .set({ sourceUrl })
                .where(eq(TasksSchema.id, taskId))
        );
        return !!result;
    }

    async backfillSourceUrls(integrationId: number, urlPrefix: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.execute(sql`
                UPDATE tasks.tasks t
                SET source_url = ${urlPrefix} || m.issue_number
                FROM tasks.integration_task_map m
                WHERE m.task_id = t.id
                  AND m.integration_id = ${integrationId}
                  AND t.source_url IS NULL
            `)
        );
        return !!result;
    }

    async updateMappingState(mappingId: number, issueState: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationTaskMapSchema)
                .set({ issueState, syncedAt: new Date() })
                .where(eq(IntegrationTaskMapSchema.id, mappingId))
        );
        return !!result;
    }

    async createTasksAndMappingsBatch(
        items: Array<{ goalId: number; description: string; integrationId: number; issueNumber: number; issueState: string; note: string | null; complete: boolean; sourceUrl: string | null }>,
    ): Promise<number> {
        if (items.length === 0) return 0;
        let created = 0;
        const BATCH_SIZE = 100;

        for (let i = 0; i < items.length; i += BATCH_SIZE) {
            const batch = items.slice(i, i + BATCH_SIZE);
            const result = await callWithCatch(() => this.db.dbDrizzle.transaction(async (tx) => {
                const top = await new TasksRepository().takeTopPlace({ tx, goalId: batch[0].goalId });
                const tasks = await tx.insert(TasksSchema).values(
                    batch.map((item, index) => ({
                        goalId: item.goalId,
                        description: item.description,
                        complete: item.complete,
                        note: item.note,
                        kanbanOrder: top - index * TasksRepository.KANBAN_ORDER_GAP,
                        sourceUrl: item.sourceUrl,
                    })),
                ).returning({ id: TasksSchema.id });

                await tx.insert(IntegrationTaskMapSchema).values(
                    tasks.map((task, idx) => ({
                        integrationId: batch[idx].integrationId,
                        taskId: task.id,
                        issueNumber: batch[idx].issueNumber,
                        issueState: batch[idx].issueState,
                    })),
                );

                return tasks.length;
            }));
            if (result) created += result;
        }

        return created;
    }

    async updateLastSyncedAt(integrationId: number): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ lastSyncedAt: new Date() })
                .where(eq(IntegrationsSchema.id, integrationId))
        );
        return !!result;
    }

    async fetchProjectOrgSlug(projectId: number): Promise<string | null> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select({ slug: OrganizationsSchema.slug })
                .from(GoalsSchema)
                .innerJoin(OrganizationsSchema, eq(GoalsSchema.organizationId, OrganizationsSchema.id))
                .where(eq(GoalsSchema.id, projectId))
        );
        if (!result || result.length === 0) return null;
        return result[0].slug;
    }

    async fetchUserLogin(userId: number): Promise<string | null> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select({ login: UsersSchema.login }).from(UsersSchema)
                .where(eq(UsersSchema.id, userId))
        );
        if (!result || result.length === 0) return null;
        return result[0].login;
    }

    private isRun(runStartedAt: Date) {
        return sql`date_trunc('milliseconds', ${IntegrationsSchema.commentsSyncStartedAt}) = ${runStartedAt.toISOString()}::timestamp`;
    }

    private toPublic(row: IntegrationPublicRow): IntegrationPublic {
        const result = row.commentsSyncResult;
        const stale = row.commentsSyncState === 'running'
            && (!row.commentsSyncHeartbeatAt || row.commentsSyncHeartbeatAt.getTime() < Date.now() - INTEGRATIONS_COMMENT_SYNC_STALE_MS);
        return {
            id: row.id,
            provider: row.provider,
            authType: row.authType,
            repoFullName: row.repoFullName,
            repoExternalId: row.repoExternalId,
            projectId: row.projectId,
            isActive: row.isActive,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            commentEvents: row.commentEvents,
            commentSettings: { sendComments: row.commentsOutboundEnabled, composerDefaultOn: row.commentsOutboundDefaultOn },
            repoVisibility: row.repoVisibility,
            commentSync: {
                state: stale ? 'failed' : row.commentsSyncState,
                startedAt: row.commentsSyncStartedAt,
                finishedAt: row.commentsSyncFinishedAt,
                issuesDone: result?.issuesDone ?? 0,
                issuesTotal: result?.issuesTotal ?? 0,
                imported: result?.imported ?? 0,
                updated: result?.updated ?? 0,
                deleted: result?.deleted ?? 0,
                reason: stale ? 'interrupted' : (result?.reason ?? null),
            },
        };
    }

    async fetchPublicById(id: number): Promise<IntegrationPublic | null> {
        const [row] = await this.db.dbDrizzle.select(this.publicColumns).from(IntegrationsSchema).where(eq(IntegrationsSchema.id, id));
        return row ? this.toPublic(row) : null;
    }

    async updateCommentSettings(args: IntegrationsCommentSettingsUpdate): Promise<IntegrationPublic | null> {
        const [row] = await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({
                ...(args.sendComments !== undefined ? { commentsOutboundEnabled: args.sendComments } : {}),
                ...(args.composerDefaultOn !== undefined ? { commentsOutboundDefaultOn: args.composerDefaultOn } : {}),
                ...(args.repoVisibility !== undefined ? { repoVisibility: args.repoVisibility } : {}),
                updatedAt: new Date(),
            })
            .where(eq(IntegrationsSchema.id, args.integrationId))
            .returning(this.publicColumns);
        return row ? this.toPublic(row) : null;
    }

    async updateRepoVisibility(args: IntegrationsVisibilityArgs): Promise<void> {
        await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ repoVisibility: args.visibility })
            .where(eq(IntegrationsSchema.id, args.integrationId));
    }

    async updateCommentEvents(args: IntegrationsCommentEventsArgs): Promise<void> {
        await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ commentEvents: args.commentEvents })
            .where(eq(IntegrationsSchema.id, args.integrationId));
    }

    async claimSyncLease(integrationId: number): Promise<boolean> {
        const rows = await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ syncLockedUntil: sql`now() + interval '5 minutes'` })
            .where(and(
                eq(IntegrationsSchema.id, integrationId),
                or(isNull(IntegrationsSchema.syncLockedUntil), lt(IntegrationsSchema.syncLockedUntil, sql`now()`)),
            ))
            .returning({ id: IntegrationsSchema.id });
        return rows.length > 0;
    }

    async releaseSyncLease(integrationId: number): Promise<void> {
        await this.db.dbDrizzle.update(IntegrationsSchema).set({ syncLockedUntil: null }).where(eq(IntegrationsSchema.id, integrationId));
    }

    async fetchMappedTaskForIssue(args: IntegrationsMappedIssueArgs): Promise<IntegrationsMappedTask | null> {
        const [row] = await this.db.dbDrizzle
            .select({ mapping: IntegrationTaskMapSchema, integration: IntegrationsSchema, goalId: TasksSchema.goalId })
            .from(IntegrationTaskMapSchema)
            .innerJoin(IntegrationsSchema, eq(IntegrationsSchema.id, IntegrationTaskMapSchema.integrationId))
            .innerJoin(TasksSchema, and(eq(TasksSchema.id, IntegrationTaskMapSchema.taskId), eq(TasksSchema.goalId, IntegrationsSchema.projectId)))
            .where(and(eq(IntegrationTaskMapSchema.integrationId, args.integrationId), eq(IntegrationTaskMapSchema.issueNumber, args.issueNumber)))
            .limit(1);
        return row ?? null;
    }

    async fetchMappedTask(taskId: number): Promise<IntegrationsMappedTask | null> {
        const [row] = await this.db.dbDrizzle
            .select({ mapping: IntegrationTaskMapSchema, integration: IntegrationsSchema, goalId: TasksSchema.goalId })
            .from(IntegrationTaskMapSchema)
            .innerJoin(IntegrationsSchema, eq(IntegrationsSchema.id, IntegrationTaskMapSchema.integrationId))
            .innerJoin(TasksSchema, and(eq(TasksSchema.id, IntegrationTaskMapSchema.taskId), eq(TasksSchema.goalId, IntegrationsSchema.projectId)))
            .where(eq(IntegrationTaskMapSchema.taskId, taskId))
            .limit(1);
        return row ?? null;
    }

    async claimReconcile(args: IntegrationsClaimArgs): Promise<Date | null> {
        const leaseFree = or(isNull(IntegrationTaskMapSchema.commentsSyncLeaseUntil), lt(IntegrationTaskMapSchema.commentsSyncLeaseUntil, sql`now()`));
        const throttle = args.kind === 'job'
            ? undefined
            : (() => {
                const column = args.kind === 'open' ? IntegrationTaskMapSchema.commentsSyncedAt : IntegrationTaskMapSchema.commentsManualSyncedAt;
                const ms = IntegrationsRepository.THROTTLE_MS[args.kind];
                return or(isNull(column), lt(column, sql`now() - make_interval(secs => ${ms / 1000})`));
            })();
        const rows = await this.db.dbDrizzle.update(IntegrationTaskMapSchema)
            .set({
                commentsSyncedAt: sql`now()`,
                commentsSyncLeaseUntil: sql`now() + make_interval(secs => ${IntegrationsRepository.LEASE_MS / 1000})`,
                ...(args.kind === 'manual' ? { commentsManualSyncedAt: sql`now()` } : {}),
            })
            .where(and(eq(IntegrationTaskMapSchema.id, args.mappingId), leaseFree, throttle))
            .returning({ syncedAt: IntegrationTaskMapSchema.commentsSyncedAt });
        return rows[0]?.syncedAt ?? null;
    }

    async releaseReconcile(mappingId: number): Promise<void> {
        await this.db.dbDrizzle.update(IntegrationTaskMapSchema)
            .set({ commentsSyncLeaseUntil: null })
            .where(eq(IntegrationTaskMapSchema.id, mappingId));
    }

    async manualRetry(mappingId: number): Promise<IntegrationsManualRetry> {
        const [row] = await this.db.dbDrizzle
            .select({
                leaseBusy: sql<boolean>`coalesce(${IntegrationTaskMapSchema.commentsSyncLeaseUntil} > now(), false)`,
                retryAfterSeconds: sql<number>`greatest(1, ceil(${IntegrationsRepository.THROTTLE_MS.manual / 1000} - extract(epoch from (now() - coalesce(${IntegrationTaskMapSchema.commentsManualSyncedAt}, now() - interval '1 day')))))::int`,
            })
            .from(IntegrationTaskMapSchema)
            .where(eq(IntegrationTaskMapSchema.id, mappingId));
        return { leaseBusy: row?.leaseBusy ?? false, retryAfterSeconds: Number(row?.retryAfterSeconds ?? 1) };
    }

    async countMappings(integrationId: number): Promise<number> {
        const [row] = await this.db.dbDrizzle.select({ value: count() }).from(IntegrationTaskMapSchema)
            .where(eq(IntegrationTaskMapSchema.integrationId, integrationId));
        return Number(row?.value ?? 0);
    }

    async startCommentSync(args: IntegrationsStartCommentSyncArgs): Promise<Date | null> {
        const rows = await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({
                commentsSyncState: 'running',
                // Millisecond precision on purpose: the run is later matched by this value, round-tripped through JSON
                commentsSyncStartedAt: new Date(),
                commentsSyncHeartbeatAt: sql`now()`,
                commentsSyncFinishedAt: null,
                commentsSyncCursor: null,
                commentsSyncResult: { issuesDone: 0, issuesTotal: args.issuesTotal, imported: 0, updated: 0, deleted: 0, skippedIssues: 0, reason: null },
            })
            .where(and(
                eq(IntegrationsSchema.id, args.integrationId),
                or(
                    isNull(IntegrationsSchema.commentsSyncState),
                    ne(IntegrationsSchema.commentsSyncState, 'running'),
                    isNull(IntegrationsSchema.commentsSyncHeartbeatAt),
                    lt(IntegrationsSchema.commentsSyncHeartbeatAt, sql`now() - make_interval(secs => ${INTEGRATIONS_COMMENT_SYNC_STALE_MS / 1000})`),
                ),
            ))
            .returning({ startedAt: IntegrationsSchema.commentsSyncStartedAt });
        return rows[0]?.startedAt ?? null;
    }

    async fetchJobMappings(args: IntegrationsJobMappingsArgs): Promise<IntegrationTaskMapSchemaTypeForSelect[]> {
        const rows = await this.db.dbDrizzle.select({ mapping: IntegrationTaskMapSchema }).from(IntegrationTaskMapSchema)
            .innerJoin(TasksSchema, and(eq(TasksSchema.id, IntegrationTaskMapSchema.taskId), eq(TasksSchema.goalId, args.projectId)))
            .where(and(
                eq(IntegrationTaskMapSchema.integrationId, args.integrationId),
                args.afterIssueNumber !== null ? gt(IntegrationTaskMapSchema.issueNumber, args.afterIssueNumber) : undefined,
            ))
            .orderBy(asc(IntegrationTaskMapSchema.issueNumber))
            .limit(args.limit);
        return rows.map((row) => row.mapping);
    }

    // One job of a run walks at a time. comments_sync_heartbeat_at is the end of the run's lease: while a job works it lies
    // a few minutes ahead, during a pause it is the resume time, and a job may claim the run only once it has passed
    async claimCommentSyncRun(args: IntegrationsCommentSyncRunArgs): Promise<boolean> {
        const rows = await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ commentsSyncHeartbeatAt: sql`now() + make_interval(secs => ${IntegrationsRepository.JOB_RUN_LEASE_MS / 1000})` })
            .where(and(
                eq(IntegrationsSchema.id, args.integrationId),
                this.isRun(args.runStartedAt),
                eq(IntegrationsSchema.commentsSyncState, 'running'),
                or(isNull(IntegrationsSchema.commentsSyncHeartbeatAt), lt(IntegrationsSchema.commentsSyncHeartbeatAt, sql`now() + interval '1 second'`)),
            ))
            .returning({ id: IntegrationsSchema.id });
        return rows.length > 0;
    }

    async recordCommentSyncProgress(args: IntegrationsCommentSyncProgressArgs): Promise<boolean> {
        const heldFor = args.resumeInSeconds ?? IntegrationsRepository.JOB_RUN_LEASE_MS / 1000;
        const rows = await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ commentsSyncCursor: args.cursor, commentsSyncHeartbeatAt: sql`now() + make_interval(secs => ${heldFor})`, commentsSyncResult: args.result })
            .where(and(
                eq(IntegrationsSchema.id, args.integrationId),
                this.isRun(args.runStartedAt),
                eq(IntegrationsSchema.commentsSyncState, 'running'),
            ))
            .returning({ id: IntegrationsSchema.id });
        return rows.length > 0;
    }

    async finishCommentSync(args: IntegrationsCommentSyncFinishArgs): Promise<void> {
        await this.db.dbDrizzle.update(IntegrationsSchema)
            .set({ commentsSyncState: args.state, commentsSyncFinishedAt: sql`now()`, commentsSyncHeartbeatAt: sql`now()`, commentsSyncResult: args.result })
            .where(and(eq(IntegrationsSchema.id, args.integrationId), this.isRun(args.runStartedAt)));
    }
}
