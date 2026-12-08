import { and, eq, inArray, ne, isNotNull, isNull, sql } from 'drizzle-orm';
import { GoalsSchema, IntegrationsSchema, IntegrationTaskMapSchema, OrganizationsSchema, TasksSchema, UsersSchema, type IntegrationsSchemaTypeForSelect, type IntegrationTaskMapSchemaTypeForSelect } from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import { callWithCatch } from '../../utils/helpers';
import type {
    GitHubAppInstallationRepoArgs,
    GitHubAppInstallationReposArgs,
    IntegrationPublic,
    IntegrationsArgAdd,
    IntegrationsArgDelete,
    IntegrationsArgSelectRepo,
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
    };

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
        return result[0];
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
        if (!result) return false;
        return result[0];
    }

    async fetchByProjectId(projectId: number): Promise<IntegrationPublic[]> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select(this.publicColumns).from(IntegrationsSchema)
                .where(eq(IntegrationsSchema.projectId, projectId))
        );
        if (!result) return [];
        return result;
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

    async updateRepo(data: IntegrationsArgSelectRepo): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    repoFullName: data.repoFullName,
                    repoExternalId: data.repoExternalId,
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
        return result[0];
    }

    async connectGitHubAppRepo(args: IntegrationsConnectGitHubAppRepoArgs): Promise<IntegrationPublic | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({
                    repoFullName: args.repoFullName,
                    repoExternalId: args.repoExternalId,
                    installationId: args.installationId,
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
        return result[0];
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

    async updateWebhook(integrationId: number, webhookId: string, webhookSecretEncrypted: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(IntegrationsSchema)
                .set({ webhookId, webhookSecretEncrypted, updatedAt: new Date() })
                .where(eq(IntegrationsSchema.id, integrationId))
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

}
