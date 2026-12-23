import { boolean, integer, pgSchema, timestamp, varchar } from 'drizzle-orm/pg-core'
import { UsersSchema } from './users.schema'

export const CalendarFeedsSchema = pgSchema('tv_auth').table('calendar_feeds', {
  userId: integer('user_id').primaryKey().references(() => UsersSchema.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).unique(),
  tokenEncrypted: varchar('token_encrypted', { length: 512 }),
  tokenCreatedAt: timestamp('token_created_at'),
  lastAccessedAt: timestamp('last_accessed_at'),
  scope: varchar({ length: 16 }).$type<'assigned' | 'visible'>().notNull().default('assigned'),
  includeCompleted: boolean('include_completed').notNull().default(false),
  locale: varchar({ length: 8 }).$type<'en' | 'ru' | 'de' | 'es' | 'pt-BR'>().notNull().default('en'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export type CalendarFeedsSchemaTypeForSelect = typeof CalendarFeedsSchema.$inferSelect
export type CalendarFeedsSchemaTypeForInsert = typeof CalendarFeedsSchema.$inferInsert
