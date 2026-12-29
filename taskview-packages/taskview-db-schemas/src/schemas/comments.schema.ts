import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, index, integer, pgSchema, primaryKey, smallint, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { IntegrationsSchema } from "./integrations.schema";
import { FilesSchema } from "./files.schema";
import { TasksSchema } from "./tasks.schema";
import { UsersSchema } from "./users.schema";

export type CommentOrigin = 'provider' | 'taskview';
export type CommentProvider = 'github' | 'gitlab' | 'gitea';
export type CommentOutboundStatus = 'pending' | 'posted' | 'failed' | 'deleted_remote';
export type CommentOutboundError = 'no_access' | 'rate_limited' | 'not_found' | 'too_long' | 'sending_off' | 'not_linked' | 'provider_error' | 'queue_error';

const commentsSchema = pgSchema('tv_comments');

export const CommentsSchema = commentsSchema.table('comments', {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    taskId: integer('task_id').notNull().references(() => TasksSchema.id, { onDelete: 'cascade' }),
    authorId: integer('author_id').references(() => UsersSchema.id, { onDelete: 'set null' }),
    parentId: integer('parent_id').references((): AnyPgColumn => CommentsSchema.id, { onDelete: 'cascade' }),
    body: text().notNull(),
    bodyText: text('body_text').notNull().default(''),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    editedAt: timestamp('edited_at'),
    deletedAt: timestamp('deleted_at'),
    pinnedAt: timestamp('pinned_at'),
    pinnedBy: integer('pinned_by').references(() => UsersSchema.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at'),
    decidedBy: integer('decided_by').references(() => UsersSchema.id, { onDelete: 'set null' }),
    origin: varchar({ length: 10 }).$type<CommentOrigin>(),
    provider: varchar({ length: 20 }).$type<CommentProvider>(),
    providerCommentId: varchar('provider_comment_id', { length: 64 }),
    providerUpdatedAt: timestamp('provider_updated_at'),
    providerTruncated: boolean('provider_truncated').notNull().default(false),
    externalLogin: varchar('external_login', { length: 255 }),
    externalAvatarUrl: varchar('external_avatar_url', { length: 2048 }),
    externalUrl: varchar('external_url', { length: 2048 }),
    outboundStatus: varchar('outbound_status', { length: 16 }).$type<CommentOutboundStatus>(),
    outboundError: varchar('outbound_error', { length: 20 }).$type<CommentOutboundError>(),
    outboundIntegrationId: integer('outbound_integration_id').references(() => IntegrationsSchema.id, { onDelete: 'set null' }),
    outboundVersion: integer('outbound_version').notNull().default(0),
    outboundPostedVersion: integer('outbound_posted_version'),
    outboundAttemptVersion: integer('outbound_attempt_version'),
    outboundAttempts: smallint('outbound_attempts').notNull().default(0),
    outboundQueuedAt: timestamp('outbound_queued_at'),
    outboundAttemptedAt: timestamp('outbound_attempted_at'),
    outboundLockedUntil: timestamp('outbound_locked_until'),
}, (t) => [
    index('comments_task_id_idx').on(t.taskId, t.id),
    index('comments_parent_idx').on(t.parentId),
    index('comments_author_created_idx').on(t.authorId, t.createdAt),
    index('comments_task_pinned_idx').on(t.taskId, t.pinnedAt),
    index('comments_task_decided_idx').on(t.taskId, t.decidedAt),
    uniqueIndex('comments_task_provider_comment_unique')
        .on(t.taskId, t.provider, t.providerCommentId)
        .where(sql`provider_comment_id IS NOT NULL`),
    index('comments_outbound_integration_idx')
        .on(t.outboundIntegrationId)
        .where(sql`outbound_integration_id IS NOT NULL`),
]);

export const CommentMentionsSchema = commentsSchema.table('comment_mentions', {
    commentId: integer('comment_id').notNull().references(() => CommentsSchema.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => UsersSchema.id, { onDelete: 'cascade' }),
}, (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index('comment_mentions_user_idx').on(t.userId, t.commentId),
]);

export const CommentReactionsSchema = commentsSchema.table('comment_reactions', {
    commentId: integer('comment_id').notNull().references(() => CommentsSchema.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => UsersSchema.id, { onDelete: 'cascade' }),
    emoji: varchar({ length: 32 }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [
    primaryKey({ columns: [t.commentId, t.userId, t.emoji] }),
    index('comment_reactions_user_idx').on(t.userId),
]);

export const CommentFilesSchema = commentsSchema.table('comment_files', {
    commentId: integer('comment_id').notNull().references(() => CommentsSchema.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull().references(() => FilesSchema.id, { onDelete: 'cascade' }),
}, (t) => [
    primaryKey({ columns: [t.commentId, t.fileId] }),
    index('comment_files_file_idx').on(t.fileId),
]);

export const CommentTaskStatesSchema = commentsSchema.table('comment_task_states', {
    taskId: integer('task_id').notNull().references(() => TasksSchema.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => UsersSchema.id, { onDelete: 'cascade' }),
    subscribed: boolean(),
    lastReadCommentId: integer('last_read_comment_id'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [
    primaryKey({ columns: [t.taskId, t.userId] }),
    index('comment_task_states_user_idx').on(t.userId),
]);

export type CommentsSchemaTypeForSelect = typeof CommentsSchema.$inferSelect;
export type CommentsSchemaTypeForInsert = typeof CommentsSchema.$inferInsert;
export type CommentTaskStatesSchemaTypeForSelect = typeof CommentTaskStatesSchema.$inferSelect;

export type CommentExternalActionKind = 'send' | 'sync';

export const CommentExternalActionsSchema = commentsSchema.table('comment_external_actions', {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer('user_id').notNull().references(() => UsersSchema.id, { onDelete: 'cascade' }),
    kind: varchar({ length: 10 }).$type<CommentExternalActionKind>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [
    index('comment_external_actions_user_kind_created_idx').on(t.userId, t.kind, t.createdAt),
]);
