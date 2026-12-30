import { boolean, integer, pgSchema, timestamp, varchar } from 'drizzle-orm/pg-core'
import { OrganizationsSchema } from './organizations.schema'
import { UsersSchema } from './users.schema'

const workTime = pgSchema('tv_work_time')

export const WorkTimeSettingsSchema = workTime.table('settings', {
  organizationId: integer('organization_id').primaryKey().references(() => OrganizationsSchema.id, { onDelete: 'cascade' }),
  enabled: boolean().notNull().default(false),
  updatedBy: integer('updated_by').references(() => UsersSchema.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const WorkTimeSessionsSchema = workTime.table('sessions', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  organizationId: integer('organization_id').notNull().references(() => OrganizationsSchema.id, { onDelete: 'cascade' }),
  userId: integer('user_id').notNull().references(() => UsersSchema.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at').notNull(),
  endedAt: timestamp('ended_at'),
  source: varchar({ length: 10 }).$type<'clock' | 'manual'>().notNull().default('clock'),
  note: varchar({ length: 500 }),
  autoStopped: boolean('auto_stopped').notNull().default(false),
  editedAt: timestamp('edited_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const WorkTimeBreaksSchema = workTime.table('breaks', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  sessionId: integer('session_id').notNull().references(() => WorkTimeSessionsSchema.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at').notNull(),
  endedAt: timestamp('ended_at'),
})

export type WorkTimeSettingsSchemaTypeForSelect = typeof WorkTimeSettingsSchema.$inferSelect
export type WorkTimeSessionsSchemaTypeForSelect = typeof WorkTimeSessionsSchema.$inferSelect
export type WorkTimeSessionsSchemaTypeForInsert = typeof WorkTimeSessionsSchema.$inferInsert
export type WorkTimeBreaksSchemaTypeForSelect = typeof WorkTimeBreaksSchema.$inferSelect
