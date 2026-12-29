import { and, asc, count, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, max, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
    CollaborationPermissionsToRoleSchema,
    CollaborationRolesSchema,
    CollaborationUsersSchema,
    CollaborationUsersToGoalsSchema,
    CollaborationUsersToRolesSchema,
    CommentExternalActionsSchema,
    CommentFilesSchema,
    CommentMentionsSchema,
    CommentTaskStatesSchema,
    type CommentTaskStatesSchemaTypeForSelect,
    CommentsSchema,
    type CommentsSchemaTypeForSelect,
    FilesSchema,
    GoalsSchema,
    NotificationsSchema,
    PermissionsSchema,
    TasksAssigneeSchema,
    TasksSchema,
    UsersSchema,
} from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import {
    COMMENT_MAX_REPLIES,
    type CommentAssigneeArgs,
    type CommentAudience,
    type CommentCountActionsArgs,
    type CommentAutoSubscribeArgs,
    type CommentFileRow,
    type CommentInsertArgs,
    type CommentInsertResult,
    type CommentRecordActionArgs,
    type CommentRootsArgs,
    type CommentRowInTxArgs,
    type CommentNotifiedArgs,
    type CommentPermissionHoldersArgs,
    type CommentListMarkedArgs,
    type CommentSetMarkArgs,
    type CommentSetMarkResult,
    type CommentSetSubscribedArgs,
    type CommentTaskRef,
    type CommentTaskUserArgs,
    type CommentUpdateRowArgs,
    type CommentUpdateRowResult,
    type CommentViewer,
} from './types';

const AuthUsers = alias(UsersSchema, 'auth_users');
const Replies = alias(CommentsSchema, 'replies');

export class CommentsRepository {
    private static readonly MARK_COLUMNS = {
        pinned: { at: CommentsSchema.pinnedAt },
        decision: { at: CommentsSchema.decidedAt },
    } as const;

    private static readonly HOUR_SECONDS = 3600;

    private readonly db = Database.getInstance();

    async getTaskRef(taskId: number): Promise<CommentTaskRef | null> {
        const [row] = await this.db.dbDrizzle
            .select({
                id: TasksSchema.id,
                goalId: TasksSchema.goalId,
                goalListId: TasksSchema.goalListId,
                description: TasksSchema.description,
                creatorId: TasksSchema.creatorId,
            })
            .from(TasksSchema)
            .where(eq(TasksSchema.id, taskId))
            .limit(1);
        return row ?? null;
    }

    async getById(commentId: number): Promise<CommentsSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle.select().from(CommentsSchema).where(eq(CommentsSchema.id, commentId)).limit(1);
        return row ?? null;
    }

    async listRoots(args: CommentRootsArgs): Promise<CommentsSchemaTypeForSelect[]> {
        const liveReply = this.db.dbDrizzle
            .select({ id: Replies.id })
            .from(Replies)
            .where(and(eq(Replies.parentId, CommentsSchema.id), isNull(Replies.deletedAt)));

        return this.db.dbDrizzle
            .select()
            .from(CommentsSchema)
            .where(
                and(
                    eq(CommentsSchema.taskId, args.taskId),
                    isNull(CommentsSchema.parentId),
                    args.beforeId !== null ? lt(CommentsSchema.id, args.beforeId) : undefined,
                    args.afterId !== null ? gt(CommentsSchema.id, args.afterId) : undefined,
                    or(isNull(CommentsSchema.deletedAt), exists(liveReply))
                )
            )
            .orderBy(args.afterId !== null ? asc(CommentsSchema.id) : desc(CommentsSchema.id))
            .limit(args.limit);
    }

    async listReplies(rootIds: number[]): Promise<CommentsSchemaTypeForSelect[]> {
        if (rootIds.length === 0) return [];
        return this.db.dbDrizzle
            .select()
            .from(CommentsSchema)
            .where(and(inArray(CommentsSchema.parentId, rootIds), isNull(CommentsSchema.deletedAt)))
            .orderBy(asc(CommentsSchema.id));
    }

    async hasLiveReplies(commentId: number): Promise<boolean> {
        const [row] = await this.db.dbDrizzle
            .select({ id: CommentsSchema.id })
            .from(CommentsSchema)
            .where(and(eq(CommentsSchema.parentId, commentId), isNull(CommentsSchema.deletedAt)))
            .limit(1);
        return row !== undefined;
    }

    async insert(args: CommentInsertArgs): Promise<CommentInsertResult> {
        return this.db.dbDrizzle.transaction(async (tx) => {
            await tx.select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.id, args.authorId)).for('no key update');
            if (args.rateLimitPerMinute > 0) {
                const [recent] = await tx
                    .select({ value: count() })
                    .from(CommentsSchema)
                    .where(and(eq(CommentsSchema.authorId, args.authorId), gt(CommentsSchema.createdAt, new Date(Date.now() - 60_000))));
                if (Number(recent?.value ?? 0) >= args.rateLimitPerMinute) return { ok: false, reason: 'rate_limited' };
            }
            // Counted under the author's row lock above, so parallel posts cannot all slip under the cap
            if (args.outbound && args.outbound.ratePerHour > 0) {
                const sent = await this.countActions({ tx, userId: args.authorId, kind: 'send', seconds: CommentsRepository.HOUR_SECONDS });
                if (sent >= args.outbound.ratePerHour) return { ok: false, reason: 'external_rate_limited' };
            }

            if (args.parentId !== null) {
                const [parent] = await tx.select().from(CommentsSchema).where(eq(CommentsSchema.id, args.parentId)).for('no key update');
                if (!parent || parent.deletedAt !== null) return { ok: false, reason: 'parent_gone' };

                const [replies] = await tx
                    .select({ value: count() })
                    .from(CommentsSchema)
                    .where(and(eq(CommentsSchema.parentId, args.parentId), isNull(CommentsSchema.deletedAt)));
                if (Number(replies?.value ?? 0) >= COMMENT_MAX_REPLIES) return { ok: false, reason: 'thread_full' };
            }

            const [row] = await tx
                .insert(CommentsSchema)
                .values({
                    taskId: args.taskId,
                    authorId: args.authorId,
                    parentId: args.parentId,
                    body: args.body,
                    bodyText: args.bodyText,
                    ...(args.outbound
                        ? {
                            origin: 'taskview' as const,
                            provider: args.outbound.provider,
                            outboundStatus: 'pending' as const,
                            outboundIntegrationId: args.outbound.integrationId,
                            outboundQueuedAt: new Date(),
                        }
                        : {}),
                })
                .returning();
            if (args.mentionedUserIds.length > 0) {
                await tx.insert(CommentMentionsSchema).values(args.mentionedUserIds.map((userId) => ({ commentId: row.id, userId })));
            }
            if (args.fileIds.length > 0) {
                await tx.insert(CommentFilesSchema).values(args.fileIds.map((fileId) => ({ commentId: row.id, fileId })));
            }
            if (args.outbound) await this.recordAction({ tx, userId: args.authorId, kind: 'send' });
            return { ok: true, row };
        });
    }

    async update(args: CommentUpdateRowArgs): Promise<CommentUpdateRowResult | null | 'external_rate_limited'> {
        return this.db.dbDrizzle.transaction(async (tx) => {
            // The author's row is locked before the comment's, in the same order as insert, so an edit and a reply never deadlock
            const [author] = await tx.select({ authorId: CommentsSchema.authorId }).from(CommentsSchema).where(eq(CommentsSchema.id, args.commentId));
            if (author?.authorId) {
                await tx.select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.id, author.authorId)).for('no key update');
            }
            const [locked] = await tx.select().from(CommentsSchema).where(eq(CommentsSchema.id, args.commentId)).for('update');
            if (!locked || locked.deletedAt !== null) return null;
            if (args.bumpOutboundVersion && locked.authorId !== null) {
                if (args.externalRatePerHour > 0) {
                    const sent = await this.countActions({ tx, userId: locked.authorId, kind: 'send', seconds: CommentsRepository.HOUR_SECONDS });
                    if (sent >= args.externalRatePerHour) return 'external_rate_limited';
                }
                await this.recordAction({ tx, userId: locked.authorId, kind: 'send' });
            }

            const [row] = await tx
                .update(CommentsSchema)
                .set({
                    body: args.body,
                    bodyText: args.bodyText,
                    editedAt: new Date(),
                    ...(args.bumpOutboundVersion ? { outboundVersion: sql`${CommentsSchema.outboundVersion} + 1`, outboundQueuedAt: new Date() } : {}),
                })
                .where(eq(CommentsSchema.id, args.commentId))
                .returning();

            const before = await tx
                .select({ userId: CommentMentionsSchema.userId })
                .from(CommentMentionsSchema)
                .where(eq(CommentMentionsSchema.commentId, args.commentId));
            const known = new Set(before.map((mention) => mention.userId));
            await tx.delete(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, args.commentId));
            if (args.mentionedUserIds.length > 0) {
                await tx.insert(CommentMentionsSchema).values(args.mentionedUserIds.map((userId) => ({ commentId: args.commentId, userId })));
            }

            if (args.fileIds !== null) {
                await tx.delete(CommentFilesSchema).where(eq(CommentFilesSchema.commentId, args.commentId));
                if (args.fileIds.length > 0) {
                    await tx.insert(CommentFilesSchema).values(args.fileIds.map((fileId) => ({ commentId: args.commentId, fileId })));
                }
            }

            return { row, addedMentionUserIds: args.mentionedUserIds.filter((userId) => !known.has(userId)) };
        });
    }

    async softDelete(commentId: number): Promise<boolean> {
        return this.db.dbDrizzle.transaction(async (tx) => {
            const [locked] = await tx.select().from(CommentsSchema).where(eq(CommentsSchema.id, commentId)).for('update');
            if (!locked || locked.deletedAt !== null) return false;

            await tx.update(CommentsSchema).set({ body: '', bodyText: '', deletedAt: new Date(), pinnedAt: null, pinnedBy: null, decidedAt: null, decidedBy: null }).where(eq(CommentsSchema.id, commentId));
            await this.clearDependents({ tx, commentId });
            return true;
        });
    }

    async countActions(args: CommentCountActionsArgs): Promise<number> {
        const [row] = await args.tx
            .select({ value: count() })
            .from(CommentExternalActionsSchema)
            .where(
                and(
                    eq(CommentExternalActionsSchema.userId, args.userId),
                    eq(CommentExternalActionsSchema.kind, args.kind),
                    gt(CommentExternalActionsSchema.createdAt, sql`now() - make_interval(secs => ${args.seconds})`),
                ),
            );
        return Number(row?.value ?? 0);
    }

    async recordAction(args: CommentRecordActionArgs): Promise<void> {
        await args.tx
            .delete(CommentExternalActionsSchema)
            .where(and(eq(CommentExternalActionsSchema.userId, args.userId), lt(CommentExternalActionsSchema.createdAt, sql`now() - interval '1 day'`)));
        await args.tx.insert(CommentExternalActionsSchema).values({ userId: args.userId, kind: args.kind });
    }

    async clearDependents(args: CommentRowInTxArgs): Promise<void> {
        await args.tx.delete(CommentMentionsSchema).where(eq(CommentMentionsSchema.commentId, args.commentId));
        await args.tx.delete(CommentFilesSchema).where(eq(CommentFilesSchema.commentId, args.commentId));
        await args.tx.delete(NotificationsSchema).where(eq(NotificationsSchema.commentId, args.commentId));
    }

    async listMarked(args: CommentListMarkedArgs): Promise<CommentsSchemaTypeForSelect[]> {
        const { at } = CommentsRepository.MARK_COLUMNS[args.mark];
        return this.db.dbDrizzle
            .select()
            .from(CommentsSchema)
            .where(and(eq(CommentsSchema.taskId, args.taskId), isNotNull(at), isNull(CommentsSchema.deletedAt)))
            .orderBy(desc(at), desc(CommentsSchema.id));
    }

    async setMark(args: CommentSetMarkArgs): Promise<CommentSetMarkResult> {
        const pinning = args.mark === 'pinned';
        const { at } = CommentsRepository.MARK_COLUMNS[args.mark];
        return this.db.dbDrizzle.transaction(async (tx) => {
            await tx.select({ id: TasksSchema.id }).from(TasksSchema).where(eq(TasksSchema.id, args.taskId)).for('no key update');
            const [locked] = await tx.select().from(CommentsSchema).where(eq(CommentsSchema.id, args.commentId)).for('update');
            if (!locked || locked.deletedAt !== null || locked.taskId !== args.taskId) return { ok: false, reason: 'gone' };
            const current = pinning ? locked.pinnedAt : locked.decidedAt;
            if (args.marked === (current !== null)) return { ok: true, row: locked, changed: false };

            if (args.marked) {
                const [marked] = await tx
                    .select({ value: count() })
                    .from(CommentsSchema)
                    .where(and(eq(CommentsSchema.taskId, args.taskId), isNotNull(at), isNull(CommentsSchema.deletedAt)));
                if (Number(marked?.value ?? 0) >= args.max) return { ok: false, reason: 'limit' };
            }

            const when = args.marked ? new Date() : null;
            const who = args.marked ? args.userId : null;
            const [row] = await tx
                .update(CommentsSchema)
                .set(pinning ? { pinnedAt: when, pinnedBy: who } : { decidedAt: when, decidedBy: who })
                .where(eq(CommentsSchema.id, args.commentId))
                .returning();
            return { ok: true, row, changed: true };
        });
    }

    async fileIdsOf(commentId: number): Promise<string[]> {
        const rows = await this.db.dbDrizzle
            .select({ fileId: CommentFilesSchema.fileId })
            .from(CommentFilesSchema)
            .where(eq(CommentFilesSchema.commentId, commentId));
        return rows.map((row) => row.fileId);
    }

    async filesFor(commentIds: number[]): Promise<CommentFileRow[]> {
        if (commentIds.length === 0) return [];
        return this.db.dbDrizzle
            .select({ commentId: CommentFilesSchema.commentId, file: FilesSchema })
            .from(CommentFilesSchema)
            .innerJoin(FilesSchema, eq(FilesSchema.id, CommentFilesSchema.fileId))
            .where(inArray(CommentFilesSchema.commentId, commentIds))
            .orderBy(FilesSchema.createdAt, FilesSchema.id);
    }

    async userNames(userIds: number[]): Promise<Map<number, string>> {
        if (userIds.length === 0) return new Map();
        const rows = await this.db.dbDrizzle
            .select({ id: UsersSchema.id, name: UsersSchema.email })
            .from(UsersSchema)
            .where(inArray(UsersSchema.id, userIds));
        return new Map(rows.map((row) => [row.id, row.name]));
    }

    async notifiedUserIds(args: CommentNotifiedArgs): Promise<number[]> {
        const rows = await this.db.dbDrizzle
            .select({ userId: NotificationsSchema.userId })
            .from(NotificationsSchema)
            .where(and(eq(NotificationsSchema.commentId, args.commentId), eq(NotificationsSchema.type, args.type)));
        return rows.map((row) => row.userId);
    }

    async deleteNotificationsOf(commentId: number): Promise<void> {
        await this.db.dbDrizzle.delete(NotificationsSchema).where(eq(NotificationsSchema.commentId, commentId));
    }

    async organizationIdOfGoal(goalId: number): Promise<number | null> {
        const [row] = await this.db.dbDrizzle
            .select({ organizationId: GoalsSchema.organizationId })
            .from(GoalsSchema)
            .where(eq(GoalsSchema.id, goalId))
            .limit(1);
        return row?.organizationId ?? null;
    }

    async getState(args: CommentTaskUserArgs): Promise<CommentTaskStatesSchemaTypeForSelect | null> {
        const [row] = await this.db.dbDrizzle
            .select()
            .from(CommentTaskStatesSchema)
            .where(and(eq(CommentTaskStatesSchema.taskId, args.taskId), eq(CommentTaskStatesSchema.userId, args.userId)))
            .limit(1);
        return row ?? null;
    }

    async markRead(args: CommentTaskUserArgs): Promise<void> {
        const [newest] = await this.db.dbDrizzle
            .select({ id: max(CommentsSchema.id) })
            .from(CommentsSchema)
            .where(eq(CommentsSchema.taskId, args.taskId));
        const lastReadCommentId = newest?.id ?? null;
        await this.db.dbDrizzle
            .insert(CommentTaskStatesSchema)
            .values({ taskId: args.taskId, userId: args.userId, lastReadCommentId })
            .onConflictDoUpdate({
                target: [CommentTaskStatesSchema.taskId, CommentTaskStatesSchema.userId],
                set: { lastReadCommentId, updatedAt: new Date() },
            });
    }

    async setSubscribed(args: CommentSetSubscribedArgs): Promise<void> {
        await this.db.dbDrizzle
            .insert(CommentTaskStatesSchema)
            .values({ taskId: args.taskId, userId: args.userId, subscribed: args.subscribed })
            .onConflictDoUpdate({
                target: [CommentTaskStatesSchema.taskId, CommentTaskStatesSchema.userId],
                set: { subscribed: args.subscribed, updatedAt: new Date() },
            });
    }

    async autoSubscribe(args: CommentAutoSubscribeArgs): Promise<void> {
        if (args.userIds.length === 0) return;
        const userIds = [...new Set(args.userIds)].sort((a, b) => a - b);
        await this.db.dbDrizzle
            .insert(CommentTaskStatesSchema)
            .values(userIds.map((userId) => ({ taskId: args.taskId, userId, subscribed: true })))
            .onConflictDoUpdate({
                target: [CommentTaskStatesSchema.taskId, CommentTaskStatesSchema.userId],
                set: { subscribed: true, updatedAt: new Date() },
                setWhere: isNull(CommentTaskStatesSchema.subscribed),
            });
    }

    async isAssignee(args: CommentAssigneeArgs): Promise<boolean> {
        const [row] = await this.db.dbDrizzle
            .select({ taskId: TasksAssigneeSchema.taskId })
            .from(TasksAssigneeSchema)
            .innerJoin(CollaborationUsersSchema, eq(CollaborationUsersSchema.id, TasksAssigneeSchema.collabUserId))
            .where(and(eq(TasksAssigneeSchema.taskId, args.taskId), eq(CollaborationUsersSchema.email, args.email)))
            .limit(1);
        return row !== undefined;
    }

    async audience(taskId: number): Promise<CommentAudience> {
        const [task, assignees, states] = await Promise.all([
            this.getTaskRef(taskId),
            this.db.dbDrizzle
                .select({ userId: AuthUsers.id })
                .from(TasksAssigneeSchema)
                .innerJoin(CollaborationUsersSchema, eq(CollaborationUsersSchema.id, TasksAssigneeSchema.collabUserId))
                .innerJoin(AuthUsers, eq(AuthUsers.email, CollaborationUsersSchema.email))
                .where(eq(TasksAssigneeSchema.taskId, taskId)),
            this.db.dbDrizzle
                .select({ userId: CommentTaskStatesSchema.userId, subscribed: CommentTaskStatesSchema.subscribed })
                .from(CommentTaskStatesSchema)
                .where(and(eq(CommentTaskStatesSchema.taskId, taskId), isNotNull(CommentTaskStatesSchema.subscribed))),
        ]);
        return {
            creatorId: task?.creatorId ?? null,
            assigneeUserIds: assignees.map((row) => row.userId),
            subscribedUserIds: states.filter((row) => row.subscribed === true).map((row) => row.userId),
            unsubscribedUserIds: states.filter((row) => row.subscribed === false).map((row) => row.userId),
        };
    }

    async permissionHolders(args: CommentPermissionHoldersArgs): Promise<CommentViewer[]> {
        const [owners, members] = await Promise.all([
            this.db.dbDrizzle
                .select({ userId: UsersSchema.id, name: UsersSchema.email })
                .from(GoalsSchema)
                .innerJoin(UsersSchema, eq(UsersSchema.id, GoalsSchema.owner))
                .where(eq(GoalsSchema.id, args.goalId)),
            this.db.dbDrizzle
                .select({ userId: AuthUsers.id, name: AuthUsers.email, permission: PermissionsSchema.name })
                .from(CollaborationUsersToGoalsSchema)
                .innerJoin(CollaborationUsersSchema, eq(CollaborationUsersSchema.id, CollaborationUsersToGoalsSchema.userId))
                .innerJoin(AuthUsers, eq(AuthUsers.email, CollaborationUsersSchema.email))
                .innerJoin(CollaborationUsersToRolesSchema, eq(CollaborationUsersToRolesSchema.userId, CollaborationUsersSchema.id))
                .innerJoin(
                    CollaborationRolesSchema,
                    and(
                        eq(CollaborationRolesSchema.id, CollaborationUsersToRolesSchema.roleId),
                        eq(CollaborationRolesSchema.goalId, CollaborationUsersToGoalsSchema.goalId)
                    )
                )
                .innerJoin(CollaborationPermissionsToRoleSchema, eq(CollaborationPermissionsToRoleSchema.roleId, CollaborationRolesSchema.id))
                .innerJoin(PermissionsSchema, eq(PermissionsSchema.id, CollaborationPermissionsToRoleSchema.permissionId))
                .where(and(eq(CollaborationUsersToGoalsSchema.goalId, args.goalId), inArray(PermissionsSchema.name, args.permissions))),
        ]);

        const holders = new Map<number, CommentViewer>(owners.map((owner) => [owner.userId, owner]));
        const granted = new Map<number, Set<string>>();
        for (const member of members) {
            const permissions = granted.get(member.userId) ?? new Set<string>();
            permissions.add(member.permission);
            granted.set(member.userId, permissions);
            if (permissions.size === args.permissions.length) holders.set(member.userId, { userId: member.userId, name: member.name });
        }
        return [...holders.values()].sort((a, b) => a.name.localeCompare(b.name));
    }
}
