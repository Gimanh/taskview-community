import { and, asc, count, eq, exists, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  CalendarFeedsSchema,
  CollaborationUsersSchema,
  GoalsSchema,
  OrganizationsSchema,
  TasksAssigneeSchema,
  TasksSchema,
  UsersSchema,
} from 'taskview-db-schemas'
import { Database } from '../../modules/db'
import { callWithCatch } from '../../utils/helpers'
import {
  CALENDAR_FEED_TOUCH_INTERVAL_MINUTES,
  type CalendarFeedAssigneeCount,
  type CalendarFeedAssigneeCountsArgs,
  type CalendarFeedEnableArgs,
  type CalendarFeedOwner,
  type CalendarFeedRotateArgs,
  type CalendarFeedRow,
  type CalendarFeedSettingsArgs,
  type CalendarFeedSettingsValues,
  type CalendarFeedTaskRow,
  type CalendarFeedTasksArgs,
  type CalendarFeedTouchArgs,
} from './types'

export class CalendarFeedRepository {
  private readonly db: Database

  constructor() {
    this.db = Database.getInstance()
  }

  async findByUserId(userId: number): Promise<CalendarFeedRow | null> {
    const [row] = await this.db.dbDrizzle
      .select()
      .from(CalendarFeedsSchema)
      .where(eq(CalendarFeedsSchema.userId, userId))
      .limit(1)
    return row ?? null
  }

  async findOwnerByTokenHash(tokenHash: string): Promise<CalendarFeedOwner | null> {
    const [row] = await this.db.dbDrizzle
      .select({
        userId: CalendarFeedsSchema.userId,
        scope: CalendarFeedsSchema.scope,
        includeCompleted: CalendarFeedsSchema.includeCompleted,
        locale: CalendarFeedsSchema.locale,
      })
      .from(CalendarFeedsSchema)
      .innerJoin(UsersSchema, eq(UsersSchema.id, CalendarFeedsSchema.userId))
      .where(and(eq(CalendarFeedsSchema.tokenHash, tokenHash), eq(UsersSchema.block, 0)))
      .limit(1)
    return row ?? null
  }

  async enable(args: CalendarFeedEnableArgs): Promise<CalendarFeedRow | null> {
    const now = new Date()
    const [row] = await this.db.dbDrizzle
      .insert(CalendarFeedsSchema)
      .values({
        userId: args.userId,
        tokenHash: args.tokenHash,
        tokenEncrypted: args.tokenEncrypted,
        tokenCreatedAt: now,
        locale: args.locale,
      })
      .onConflictDoUpdate({
        target: CalendarFeedsSchema.userId,
        set: {
          tokenHash: args.tokenHash,
          tokenEncrypted: args.tokenEncrypted,
          tokenCreatedAt: now,
          lastAccessedAt: null,
          locale: args.locale,
          updatedAt: now,
        },
        setWhere: isNull(CalendarFeedsSchema.tokenHash),
      })
      .returning()
    return row ?? null
  }

  async rotate(args: CalendarFeedRotateArgs): Promise<CalendarFeedRow | null> {
    const now = new Date()
    const [row] = await this.db.dbDrizzle
      .update(CalendarFeedsSchema)
      .set({
        tokenHash: args.tokenHash,
        tokenEncrypted: args.tokenEncrypted,
        tokenCreatedAt: now,
        lastAccessedAt: null,
        updatedAt: now,
      })
      .where(and(eq(CalendarFeedsSchema.userId, args.userId), isNotNull(CalendarFeedsSchema.tokenHash)))
      .returning()
    return row ?? null
  }

  async disable(userId: number): Promise<CalendarFeedRow | null> {
    const [row] = await this.db.dbDrizzle
      .update(CalendarFeedsSchema)
      .set({
        tokenHash: null,
        tokenEncrypted: null,
        tokenCreatedAt: null,
        lastAccessedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(CalendarFeedsSchema.userId, userId))
      .returning()
    return row ?? null
  }

  async updateSettings(args: CalendarFeedSettingsArgs): Promise<CalendarFeedRow | null> {
    const values: CalendarFeedSettingsValues = { updatedAt: new Date() }
    if (args.scope !== undefined) values.scope = args.scope
    if (args.includeCompleted !== undefined) values.includeCompleted = args.includeCompleted
    if (args.locale !== undefined) values.locale = args.locale
    const [row] = await this.db.dbDrizzle
      .update(CalendarFeedsSchema)
      .set(values)
      .where(and(eq(CalendarFeedsSchema.userId, args.userId), isNotNull(CalendarFeedsSchema.tokenHash)))
      .returning()
    return row ?? null
  }

  async touchLastAccessed(args: CalendarFeedTouchArgs): Promise<void> {
    await callWithCatch(() =>
      this.db.dbDrizzle
        .update(CalendarFeedsSchema)
        .set({ lastAccessedAt: sql`now()` })
        .where(
          and(
            eq(CalendarFeedsSchema.userId, args.userId),
            eq(CalendarFeedsSchema.tokenHash, args.tokenHash),
            or(
              isNull(CalendarFeedsSchema.lastAccessedAt),
              lt(
                CalendarFeedsSchema.lastAccessedAt,
                sql`now() - make_interval(mins => ${CALENDAR_FEED_TOUCH_INTERVAL_MINUTES})`
              )
            )
          )
        )
    )
  }

  async fetchFeedTasks(args: CalendarFeedTasksArgs): Promise<CalendarFeedTaskRow[]> {
    if (args.goalIds.length === 0) return []
    const last = sql`COALESCE(${TasksSchema.endDate}, ${TasksSchema.startDate})`
    const conditions = [
      inArray(TasksSchema.goalId, args.goalIds),
      or(isNull(TasksSchema.parentId), inArray(TasksSchema.goalId, args.subtaskGoalIds)),
      sql`${last} >= ${args.from}`,
      sql`COALESCE(${TasksSchema.startDate}, ${TasksSchema.endDate}) <= ${args.to}`,
    ]
    if (!args.includeCompleted) {
      conditions.push(sql`${TasksSchema.complete} IS NOT TRUE`)
    }
    if (args.assigneeEmail !== null) {
      conditions.push(
        exists(
          this.db.dbDrizzle
            .select({ taskId: TasksAssigneeSchema.taskId })
            .from(TasksAssigneeSchema)
            .innerJoin(CollaborationUsersSchema, eq(CollaborationUsersSchema.id, TasksAssigneeSchema.collabUserId))
            .where(
              and(
                eq(TasksAssigneeSchema.taskId, TasksSchema.id),
                eq(CollaborationUsersSchema.email, args.assigneeEmail)
              )
            )
        )
      )
    }
    const parents = alias(TasksSchema, 'parents')
    return await this.db.dbDrizzle
      .select({
        id: TasksSchema.id,
        goalId: TasksSchema.goalId,
        description: TasksSchema.description,
        startDate: TasksSchema.startDate,
        endDate: TasksSchema.endDate,
        startTime: TasksSchema.startTime,
        endTime: TasksSchema.endTime,
        complete: TasksSchema.complete,
        goalName: GoalsSchema.name,
        orgSlug: OrganizationsSchema.slug,
        parentDescription: parents.description,
      })
      .from(TasksSchema)
      .innerJoin(GoalsSchema, and(eq(GoalsSchema.id, TasksSchema.goalId), eq(GoalsSchema.archive, 0)))
      .leftJoin(OrganizationsSchema, eq(OrganizationsSchema.id, GoalsSchema.organizationId))
      .leftJoin(parents, eq(parents.id, TasksSchema.parentId))
      .where(and(...conditions))
      .orderBy(
        sql`(${last} < ${args.today}) ASC`,
        sql`CASE WHEN ${last} >= ${args.today} THEN ${last} END ASC`,
        sql`${last} DESC`,
        asc(TasksSchema.id)
      )
      .limit(args.limit)
  }

  async fetchAssigneeCounts(args: CalendarFeedAssigneeCountsArgs): Promise<CalendarFeedAssigneeCount[]> {
    if (args.taskIds.length === 0) return []
    return await this.db.dbDrizzle
      .select({
        taskId: TasksAssigneeSchema.taskId,
        total: count(),
        mine: sql<number>`count(*) FILTER (WHERE ${CollaborationUsersSchema.email} = ${args.email})`.mapWith(Number),
      })
      .from(TasksAssigneeSchema)
      .innerJoin(CollaborationUsersSchema, eq(CollaborationUsersSchema.id, TasksAssigneeSchema.collabUserId))
      .where(inArray(TasksAssigneeSchema.taskId, args.taskIds))
      .groupBy(TasksAssigneeSchema.taskId)
  }
}
