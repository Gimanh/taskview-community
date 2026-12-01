import { type AnyPgColumn, boolean, index, integer, pgSchema, primaryKey, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { FilesSchema } from "./files.schema";
import { TasksSchema } from "./tasks.schema";
import { UsersSchema } from "./users.schema";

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
}, (t) => [
    index('comments_task_id_idx').on(t.taskId, t.id),
    index('comments_parent_idx').on(t.parentId),
    index('comments_author_created_idx').on(t.authorId, t.createdAt),
    index('comments_task_pinned_idx').on(t.taskId, t.pinnedAt),
    index('comments_task_decided_idx').on(t.taskId, t.decidedAt),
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
