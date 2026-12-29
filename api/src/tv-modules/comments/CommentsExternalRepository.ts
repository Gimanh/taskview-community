import { and, count, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import {
    CommentExternalActionsSchema,
    CommentMentionsSchema,
    CommentsSchema,
    type CommentsSchemaTypeForSelect,
    IntegrationTaskMapSchema,
    IntegrationsSchema,
    TasksSchema,
    UsersSchema,
} from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import { CommentsRepository } from './CommentsRepository';
import type {
    CommentAdoptArgs,
    CommentExternalRowsArgs,
    CommentImportInsertArgs,
    CommentImportUpdateArgs,
    CommentLiveExternalIds,
    CommentOutboundFailArgs,
    CommentOutboundPostedVersionArgs,
    CommentOutboundRecordPostedArgs,
    CommentOutboundReleaseArgs,
    CommentOutboundRetryArgs,
    CommentProviderIdsArgs,
    CommentRowInTxArgs,
    CommentStillLinkedArgs,
    CommentSyncPressArgs,
    CommentSyncPressResult,
    CommentsDbTransaction,
    CommentTaskInTxArgs,
    CommentTombstoneInsertArgs,
} from './types';

export class CommentsExternalRepository {
    private static readonly PG_UNIQUE_VIOLATION = '23505';
    // Longer than a runner's longest pass: a few provider requests, each cut off by the provider timeout
    static readonly LEASE_MS = 5 * 60 * 1000;
    private static readonly PRESS_WINDOW_SECONDS = 60;

    private readonly db = Database.getInstance();
    private readonly comments = new CommentsRepository();

    async transaction<T>(work: (tx: CommentsDbTransaction) => Promise<T>): Promise<T> {
        return this.db.dbDrizzle.transaction(work);
    }

    // Serialises the imports of one task, so the per-task cap and the order of new rows hold under concurrency
    async lockTask(args: CommentTaskInTxArgs): Promise<boolean> {
        const [task] = await args.tx.select({ id: TasksSchema.id }).from(TasksSchema).where(eq(TasksSchema.id, args.taskId)).for('no key update');
        return task !== undefined;
    }

    async rowsByProviderIds(args: CommentExternalRowsArgs): Promise<CommentsSchemaTypeForSelect[]> {
        if (args.providerCommentIds.length === 0) return [];
        return (args.tx ?? this.db.dbDrizzle)
            .select()
            .from(CommentsSchema)
            .where(
                and(
                    eq(CommentsSchema.taskId, args.taskId),
                    eq(CommentsSchema.provider, args.provider),
                    inArray(CommentsSchema.providerCommentId, args.providerCommentIds),
                ),
            );
    }

    async importedCount(args: CommentTaskInTxArgs): Promise<number> {
        const [row] = await args.tx
            .select({ value: count() })
            .from(CommentsSchema)
            .where(and(eq(CommentsSchema.taskId, args.taskId), eq(CommentsSchema.origin, 'provider'), isNull(CommentsSchema.deletedAt)));
        return Number(row?.value ?? 0);
    }

    async stillLinked(args: CommentStillLinkedArgs): Promise<boolean> {
        const [row] = await args.tx
            .select({ id: IntegrationTaskMapSchema.id })
            .from(IntegrationTaskMapSchema)
            .innerJoin(IntegrationsSchema, eq(IntegrationsSchema.id, IntegrationTaskMapSchema.integrationId))
            .innerJoin(TasksSchema, and(eq(TasksSchema.id, IntegrationTaskMapSchema.taskId), eq(TasksSchema.goalId, IntegrationsSchema.projectId)))
            .where(
                and(
                    eq(IntegrationTaskMapSchema.integrationId, args.integrationId),
                    eq(IntegrationTaskMapSchema.taskId, args.taskId),
                    eq(IntegrationsSchema.isActive, true),
                ),
            )
            .limit(1);
        return row !== undefined;
    }

    async insertImported(args: CommentImportInsertArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const { item } = args;
        const [row] = await args.tx
            .insert(CommentsSchema)
            .values({
                taskId: args.taskId,
                authorId: null,
                parentId: null,
                body: item.formatted.html,
                bodyText: item.formatted.text,
                createdAt: item.createdAt,
                origin: 'provider',
                provider: args.provider,
                providerCommentId: item.id,
                providerUpdatedAt: item.updatedAt,
                providerTruncated: item.formatted.truncated,
                externalLogin: item.login ?? '',
                externalAvatarUrl: item.avatarUrl,
                externalUrl: item.url,
            })
            .onConflictDoNothing({
                target: [CommentsSchema.taskId, CommentsSchema.provider, CommentsSchema.providerCommentId],
                where: isNotNull(CommentsSchema.providerCommentId),
            })
            .returning();
        return row ?? null;
    }

    async updateImported(args: CommentImportUpdateArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const { item, row } = args;
        const bodyChanged = row.body !== item.formatted.html;
        const [updated] = await args.tx
            .update(CommentsSchema)
            .set({
                body: item.formatted.html,
                bodyText: item.formatted.text,
                providerTruncated: item.formatted.truncated,
                providerUpdatedAt: item.updatedAt,
                ...(bodyChanged ? { editedAt: new Date() } : {}),
                ...(item.login !== null ? { externalLogin: item.login, externalAvatarUrl: item.avatarUrl } : {}),
            })
            .where(
                and(
                    eq(CommentsSchema.id, row.id),
                    eq(CommentsSchema.origin, 'provider'),
                    isNull(CommentsSchema.deletedAt),
                    or(isNull(CommentsSchema.providerUpdatedAt), lt(CommentsSchema.providerUpdatedAt, item.updatedAt)),
                ),
            )
            .returning();
        return updated ?? null;
    }

    async tombstone(args: CommentRowInTxArgs): Promise<void> {
        await args.tx
            .update(CommentsSchema)
            .set({
                body: '',
                bodyText: '',
                deletedAt: new Date(),
                pinnedAt: null,
                pinnedBy: null,
                decidedAt: null,
                decidedBy: null,
                externalLogin: '',
                externalAvatarUrl: null,
                externalUrl: null,
                providerTruncated: false,
            })
            .where(and(eq(CommentsSchema.id, args.commentId), eq(CommentsSchema.origin, 'provider'), isNull(CommentsSchema.deletedAt)));
        await this.comments.clearDependents(args);
    }

    // A deletion for a comment never imported: the row keeps a later replay from bringing it back
    async insertTombstone(args: CommentTombstoneInsertArgs): Promise<void> {
        await args.tx
            .insert(CommentsSchema)
            .values({
                taskId: args.taskId,
                authorId: null,
                body: '',
                bodyText: '',
                deletedAt: new Date(),
                origin: 'provider',
                provider: args.provider,
                providerCommentId: args.providerCommentId,
                externalLogin: '',
            })
            .onConflictDoNothing({
                target: [CommentsSchema.taskId, CommentsSchema.provider, CommentsSchema.providerCommentId],
                where: isNotNull(CommentsSchema.providerCommentId),
            });
    }

    async markDeletedRemote(args: CommentRowInTxArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await args.tx
            .update(CommentsSchema)
            .set({ outboundStatus: 'deleted_remote', outboundError: null })
            .where(
                and(
                    eq(CommentsSchema.id, args.commentId),
                    eq(CommentsSchema.origin, 'taskview'),
                    isNull(CommentsSchema.deletedAt),
                    ne(CommentsSchema.outboundStatus, 'deleted_remote'),
                ),
            )
            .returning();
        return row ?? null;
    }

    async adopt(args: CommentAdoptArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const update = async (tx: CommentsDbTransaction) => {
            const [row] = await tx
                .update(CommentsSchema)
                .set({
                    providerCommentId: args.providerCommentId,
                    externalUrl: args.url,
                    outboundStatus: 'posted',
                    outboundError: null,
                    outboundAttempts: 0,
                    outboundPostedVersion: sql`coalesce(${CommentsSchema.outboundAttemptVersion}, 0)`,
                })
                .where(
                    and(
                        eq(CommentsSchema.id, args.commentId),
                        eq(CommentsSchema.taskId, args.taskId),
                        eq(CommentsSchema.origin, 'taskview'),
                        eq(CommentsSchema.provider, args.provider),
                        isNull(CommentsSchema.providerCommentId),
                        isNotNull(CommentsSchema.outboundAttemptedAt),
                    ),
                )
                .returning();
            return row ?? null;
        };
        // Inside a caller's transaction the update runs in a savepoint, caught outside it: the savepoint is rolled back
        // on a unique violation and the caller's batch goes on
        try {
            return await (args.tx ? args.tx.transaction(update) : this.transaction(update));
        } catch (error) {
            if (this.isUniqueViolation(error)) return null;
            throw error;
        }
    }

    async liveExternalIds(args: CommentProviderIdsArgs): Promise<CommentLiveExternalIds> {
        const rows = await this.db.dbDrizzle
            .select({ origin: CommentsSchema.origin, providerCommentId: CommentsSchema.providerCommentId, status: CommentsSchema.outboundStatus })
            .from(CommentsSchema)
            .where(
                and(
                    eq(CommentsSchema.taskId, args.taskId),
                    eq(CommentsSchema.provider, args.provider),
                    isNotNull(CommentsSchema.providerCommentId),
                    isNull(CommentsSchema.deletedAt),
                ),
            );
        return {
            imported: rows.filter((row) => row.origin === 'provider').map((row) => row.providerCommentId as string),
            posted: rows.filter((row) => row.origin === 'taskview' && row.status === 'posted').map((row) => row.providerCommentId as string),
        };
    }

    async getById(commentId: number): Promise<CommentsSchemaTypeForSelect | null> {
        return this.comments.getById(commentId);
    }

    async lease(commentId: number): Promise<CommentsSchemaTypeForSelect | null> {
        // Written from JavaScript, millisecond precision: the release matches this exact value
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundLockedUntil: new Date(Date.now() + CommentsExternalRepository.LEASE_MS) })
            .where(
                and(
                    eq(CommentsSchema.id, commentId),
                    eq(CommentsSchema.origin, 'taskview'),
                    or(isNull(CommentsSchema.outboundLockedUntil), lt(CommentsSchema.outboundLockedUntil, sql`now()`)),
                ),
            )
            .returning();
        return row ?? null;
    }

    // Only the runner's own lease: a runner that outlived it must not free another runner's
    async release(args: CommentOutboundReleaseArgs): Promise<void> {
        await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundLockedUntil: null })
            .where(and(eq(CommentsSchema.id, args.commentId), eq(CommentsSchema.outboundLockedUntil, args.lockedUntil)));
    }

    async mentionedUserIds(commentIds: number[]): Promise<number[]> {
        if (commentIds.length === 0) return [];
        const rows = await this.db.dbDrizzle
            .select({ userId: CommentMentionsSchema.userId })
            .from(CommentMentionsSchema)
            .where(inArray(CommentMentionsSchema.commentId, commentIds));
        return [...new Set(rows.map((row) => row.userId))];
    }

    // Committed before the request is sent: a crash after it leaves a trace that the outcome is unknown
    async markAttempt(commentId: number): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundAttemptedAt: sql`now()`, outboundAttemptVersion: sql`${CommentsSchema.outboundVersion}` })
            .where(
                and(
                    eq(CommentsSchema.id, commentId),
                    eq(CommentsSchema.origin, 'taskview'),
                    eq(CommentsSchema.outboundStatus, 'pending'),
                    isNull(CommentsSchema.deletedAt),
                ),
            )
            .returning();
        return row ?? null;
    }

    async recordPosted(args: CommentOutboundRecordPostedArgs): Promise<CommentsSchemaTypeForSelect | null | 'conflict'> {
        try {
            const [row] = await this.db.dbDrizzle
                .update(CommentsSchema)
                .set({
                    providerCommentId: args.providerCommentId,
                    externalUrl: args.url,
                    outboundStatus: 'posted',
                    outboundError: null,
                    outboundAttempts: 0,
                    outboundPostedVersion: args.postedVersion,
                })
                .where(
                    and(
                        eq(CommentsSchema.id, args.commentId),
                        or(isNull(CommentsSchema.providerCommentId), eq(CommentsSchema.providerCommentId, args.providerCommentId)),
                    ),
                )
                .returning();
            return row ?? null;
        } catch (error) {
            if (this.isUniqueViolation(error)) return 'conflict';
            throw error;
        }
    }

    async setPostedVersion(args: CommentOutboundPostedVersionArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundPostedVersion: args.postedVersion, outboundAttempts: 0, outboundError: null })
            .where(eq(CommentsSchema.id, args.commentId))
            .returning();
        return row ?? null;
    }

    async fail(args: CommentOutboundFailArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundStatus: 'failed', outboundError: args.error })
            .where(and(eq(CommentsSchema.id, args.commentId), eq(CommentsSchema.origin, 'taskview'), isNull(CommentsSchema.deletedAt)))
            .returning();
        return row ?? null;
    }

    async markDeletedRemoteById(commentId: number): Promise<CommentsSchemaTypeForSelect | null> {
        return this.transaction((tx) => this.markDeletedRemote({ tx, commentId }));
    }

    async incrementAttempts(commentId: number): Promise<number> {
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundAttempts: sql`${CommentsSchema.outboundAttempts} + 1` })
            .where(eq(CommentsSchema.id, commentId))
            .returning({ attempts: CommentsSchema.outboundAttempts });
        return row?.attempts ?? 0;
    }

    async resetForRetry(args: CommentOutboundRetryArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle
            .update(CommentsSchema)
            .set({ outboundStatus: 'pending', outboundError: null, outboundAttempts: 0, outboundQueuedAt: sql`now()` })
            .where(
                and(
                    eq(CommentsSchema.id, args.commentId),
                    eq(CommentsSchema.origin, 'taskview'),
                    isNull(CommentsSchema.deletedAt),
                    eq(CommentsSchema.outboundStatus, args.status),
                ),
            )
            .returning();
        return row ?? null;
    }

    async recordSyncPress(args: CommentSyncPressArgs): Promise<CommentSyncPressResult> {
        return this.transaction(async (tx) => {
            await tx.select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.id, args.userId)).for('no key update');
            const pressed = await this.comments.countActions({ tx, userId: args.userId, kind: 'sync', seconds: CommentsExternalRepository.PRESS_WINDOW_SECONDS });
            if (pressed < args.perMinute) {
                await this.comments.recordAction({ tx, userId: args.userId, kind: 'sync' });
                return { ok: true };
            }
            const [oldest] = await tx
                .select({
                    seconds: sql<number>`greatest(1, ceil(${CommentsExternalRepository.PRESS_WINDOW_SECONDS} - extract(epoch from (now() - min(${CommentExternalActionsSchema.createdAt})))))::int`,
                })
                .from(CommentExternalActionsSchema)
                .where(
                    and(
                        eq(CommentExternalActionsSchema.userId, args.userId),
                        eq(CommentExternalActionsSchema.kind, 'sync'),
                        gt(CommentExternalActionsSchema.createdAt, sql`now() - make_interval(secs => ${CommentsExternalRepository.PRESS_WINDOW_SECONDS})`),
                    ),
                );
            return { ok: false, retryAfterSeconds: Number(oldest?.seconds ?? 1) };
        });
    }

    async userLogins(userIds: number[]): Promise<Map<number, string>> {
        if (userIds.length === 0) return new Map();
        const rows = await this.db.dbDrizzle
            .select({ id: UsersSchema.id, login: UsersSchema.login })
            .from(UsersSchema)
            .where(inArray(UsersSchema.id, userIds));
        return new Map(rows.map((row) => [row.id, row.login ?? '']));
    }

    private isUniqueViolation(error: unknown): boolean {
        if (typeof error !== 'object' || error === null) return false;
        const { code, cause } = error as { code?: string; cause?: { code?: string } };
        return code === CommentsExternalRepository.PG_UNIQUE_VIOLATION || cause?.code === CommentsExternalRepository.PG_UNIQUE_VIOLATION;
    }
}
