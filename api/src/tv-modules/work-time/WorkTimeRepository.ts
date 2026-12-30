import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import {
  OrganizationsSchema,
  UsersSchema,
  WorkTimeBreaksSchema,
  WorkTimeSessionsSchema,
  WorkTimeSettingsSchema,
  type WorkTimeSettingsSchemaTypeForSelect,
} from 'taskview-db-schemas'
import { Database } from '../../modules/db'
import type {
  WorkTimeAttachBreaksArgs,
  WorkTimeAutoStopped,
  WorkTimeBreakRow,
  WorkTimeBreakStampArgs,
  WorkTimeFindSessionArgs,
  WorkTimeInsertBreaksArgs,
  WorkTimeInsertSessionArgs,
  WorkTimeMemberArgs,
  WorkTimeOpenSessionArgs,
  WorkTimeOrganizationTxArgs,
  WorkTimeOverlapArgs,
  WorkTimeSaveSettingsArgs,
  WorkTimeSessionInTxArgs,
  WorkTimeSessionRow,
  WorkTimeSessionsInRangeArgs,
  WorkTimeSessionsStartedInArgs,
  WorkTimeSessionWithBreaks,
  WorkTimeStampArgs,
  WorkTimeTransaction,
  WorkTimeUpdateSessionRowArgs,
  WorkTimeStopAtArgs,
  WorkTimeStopRunningArgs,
  WorkTimeUserLockArgs,
} from './types'
import { WORK_TIME_MAX_SESSION_MS } from './types'

export class WorkTimeRepository {
  private static readonly PG_UNIQUE_VIOLATION = '23505'
  private readonly db = Database.getInstance()

  async getSettings(organizationId: number): Promise<WorkTimeSettingsSchemaTypeForSelect | null> {
    const [row] = await this.db.dbDrizzle
      .select()
      .from(WorkTimeSettingsSchema)
      .where(eq(WorkTimeSettingsSchema.organizationId, organizationId))
      .limit(1)
    return row ?? null
  }

  async saveSettings(args: WorkTimeSaveSettingsArgs): Promise<WorkTimeSettingsSchemaTypeForSelect> {
    const [row] = await args.tx
      .insert(WorkTimeSettingsSchema)
      .values({ organizationId: args.organizationId, enabled: args.enabled, updatedBy: args.updatedBy })
      .onConflictDoUpdate({
        target: WorkTimeSettingsSchema.organizationId,
        set: { enabled: args.enabled, updatedBy: args.updatedBy, updatedAt: sql`now()` },
      })
      .returning()
    return row
  }

  // FOR SHARE waits for an admin who is turning working time off, so no clock action slips in after the running sessions were stopped
  async isEnabledLocked(args: WorkTimeOrganizationTxArgs): Promise<boolean> {
    const [row] = await args.tx
      .select({ enabled: WorkTimeSettingsSchema.enabled })
      .from(WorkTimeSettingsSchema)
      .where(eq(WorkTimeSettingsSchema.organizationId, args.organizationId))
      .for('share')
    return row?.enabled ?? false
  }

  async stopRunning(args: WorkTimeStopRunningArgs): Promise<WorkTimeAutoStopped[]> {
    const running = args.tx
      .select({ id: WorkTimeSessionsSchema.id })
      .from(WorkTimeSessionsSchema)
      .where(and(eq(WorkTimeSessionsSchema.organizationId, args.organizationId), isNull(WorkTimeSessionsSchema.endedAt)))
    await args.tx
      .update(WorkTimeBreaksSchema)
      .set({ endedAt: sql`greatest(${args.at.toISOString()}::timestamp, ${WorkTimeBreaksSchema.startedAt} + interval '1 second')` })
      .where(and(inArray(WorkTimeBreaksSchema.sessionId, running), isNull(WorkTimeBreaksSchema.endedAt)))
    return args.tx
      .update(WorkTimeSessionsSchema)
      .set({
        endedAt: sql`greatest(${args.at.toISOString()}::timestamp, ${WorkTimeSessionsSchema.startedAt} + interval '1 second')`,
        autoStopped: true,
      })
      .where(and(eq(WorkTimeSessionsSchema.organizationId, args.organizationId), isNull(WorkTimeSessionsSchema.endedAt)))
      .returning({
        id: WorkTimeSessionsSchema.id,
        organizationId: WorkTimeSessionsSchema.organizationId,
        userId: WorkTimeSessionsSchema.userId,
      })
  }

  transaction<T>(work: (tx: WorkTimeTransaction) => Promise<T>): Promise<T> {
    return this.db.dbDrizzle.transaction(work)
  }

  // Serialises one member's changes, so two requests cannot both pass the overlap check
  async lockUser(args: WorkTimeUserLockArgs): Promise<void> {
    await args.tx.select({ id: UsersSchema.id }).from(UsersSchema).where(eq(UsersSchema.id, args.userId)).for('no key update')
  }

  async findOpenSession(args: WorkTimeOpenSessionArgs): Promise<WorkTimeSessionWithBreaks | null> {
    const executor = args.tx ?? this.db.dbDrizzle
    const [session] = await executor
      .select()
      .from(WorkTimeSessionsSchema)
      .where(and(this.ownedBy(args), isNull(WorkTimeSessionsSchema.endedAt)))
      .limit(1)
    if (!session) return null
    const [item] = await this.attachBreaks({ sessions: [session], tx: args.tx })
    return item
  }

  async findSession(args: WorkTimeFindSessionArgs): Promise<WorkTimeSessionWithBreaks | null> {
    const executor = args.tx ?? this.db.dbDrizzle
    const [session] = await executor
      .select()
      .from(WorkTimeSessionsSchema)
      .where(and(this.ownedBy(args), eq(WorkTimeSessionsSchema.id, args.sessionId)))
      .limit(1)
    if (!session) return null
    const [item] = await this.attachBreaks({ sessions: [session], tx: args.tx })
    return item
  }

  async sessionsInRange(args: WorkTimeSessionsInRangeArgs): Promise<WorkTimeSessionWithBreaks[]> {
    const sessions = await this.db.dbDrizzle
      .select()
      .from(WorkTimeSessionsSchema)
      .where(
        and(
          this.ownedBy(args),
          lt(WorkTimeSessionsSchema.startedAt, args.to),
          or(isNull(WorkTimeSessionsSchema.endedAt), gt(WorkTimeSessionsSchema.endedAt, args.from)),
        ),
      )
      .orderBy(asc(WorkTimeSessionsSchema.startedAt))
    return this.attachBreaks({ sessions })
  }

  async sessionsStartedIn(args: WorkTimeSessionsStartedInArgs): Promise<WorkTimeSessionWithBreaks[]> {
    const sessions = await this.db.dbDrizzle
      .select()
      .from(WorkTimeSessionsSchema)
      .where(
        and(
          this.ownedBy(args),
          gte(WorkTimeSessionsSchema.startedAt, args.from),
          lt(WorkTimeSessionsSchema.startedAt, args.to),
        ),
      )
      .orderBy(asc(WorkTimeSessionsSchema.startedAt))
    return this.attachBreaks({ sessions })
  }

  async insertClockIn(args: WorkTimeStampArgs): Promise<WorkTimeSessionRow | 'conflict'> {
    try {
      const [row] = await args.tx
        .insert(WorkTimeSessionsSchema)
        .values({ organizationId: args.organizationId, userId: args.userId, startedAt: args.at, source: 'clock' })
        .returning()
      return row
    } catch (error) {
      if (this.isUniqueViolation(error)) return 'conflict'
      throw error
    }
  }

  async insertBreak(args: WorkTimeBreakStampArgs): Promise<WorkTimeBreakRow | 'conflict'> {
    try {
      const [row] = await args.tx
        .insert(WorkTimeBreaksSchema)
        .values({ sessionId: args.sessionId, startedAt: args.at })
        .returning()
      return row
    } catch (error) {
      if (this.isUniqueViolation(error)) return 'conflict'
      throw error
    }
  }

  async endOpenBreak(args: WorkTimeBreakStampArgs): Promise<WorkTimeBreakRow | null> {
    const [row] = await args.tx
      .update(WorkTimeBreaksSchema)
      .set({ endedAt: sql`greatest(${args.at.toISOString()}::timestamp, ${WorkTimeBreaksSchema.startedAt} + interval '1 second')` })
      .where(and(eq(WorkTimeBreaksSchema.sessionId, args.sessionId), isNull(WorkTimeBreaksSchema.endedAt)))
      .returning()
    return row ?? null
  }

  async closeSession(args: WorkTimeBreakStampArgs): Promise<WorkTimeSessionRow | null> {
    const [row] = await args.tx
      .update(WorkTimeSessionsSchema)
      .set({ endedAt: sql`greatest(${args.at.toISOString()}::timestamp, ${WorkTimeSessionsSchema.startedAt} + interval '1 second')` })
      .where(and(eq(WorkTimeSessionsSchema.id, args.sessionId), isNull(WorkTimeSessionsSchema.endedAt)))
      .returning()
    return row ?? null
  }

  // A running session counts as lasting until now
  async hasOverlap(args: WorkTimeOverlapArgs): Promise<boolean> {
    const [row] = await args.tx
      .select({ id: WorkTimeSessionsSchema.id })
      .from(WorkTimeSessionsSchema)
      .where(
        and(
          this.ownedBy(args),
          args.excludeSessionId === null ? undefined : ne(WorkTimeSessionsSchema.id, args.excludeSessionId),
          lt(WorkTimeSessionsSchema.startedAt, args.endedAt),
          sql`coalesce(${WorkTimeSessionsSchema.endedAt}, now()) > ${args.startedAt.toISOString()}::timestamp`,
        ),
      )
      .limit(1)
    return row !== undefined
  }

  async insertManual(args: WorkTimeInsertSessionArgs): Promise<WorkTimeSessionRow> {
    const [row] = await args.tx
      .insert(WorkTimeSessionsSchema)
      .values({
        organizationId: args.organizationId,
        userId: args.userId,
        startedAt: args.startedAt,
        endedAt: args.endedAt,
        note: args.note,
        source: 'manual',
        editedAt: sql`now()`,
      })
      .returning()
    await this.insertBreaks({ tx: args.tx, sessionId: row.id, breaks: args.breaks })
    return row
  }

  async updateSessionRow(args: WorkTimeUpdateSessionRowArgs): Promise<WorkTimeSessionRow | null> {
    const [row] = await args.tx
      .update(WorkTimeSessionsSchema)
      .set({ startedAt: args.startedAt, endedAt: args.endedAt, note: args.note, editedAt: sql`now()` })
      .where(eq(WorkTimeSessionsSchema.id, args.sessionId))
      .returning()
    if (!row) return null
    if (args.breaks !== null) {
      await args.tx.delete(WorkTimeBreaksSchema).where(eq(WorkTimeBreaksSchema.sessionId, args.sessionId))
      await this.insertBreaks({ tx: args.tx, sessionId: args.sessionId, breaks: args.breaks })
    }
    return row
  }

  async deleteSession(args: WorkTimeSessionInTxArgs): Promise<boolean> {
    const rows = await args.tx
      .delete(WorkTimeSessionsSchema)
      .where(eq(WorkTimeSessionsSchema.id, args.sessionId))
      .returning({ id: WorkTimeSessionsSchema.id })
    return rows.length > 0
  }

  // Sessions still running past the organization's time_tracking_autostop_hours
  async autoStopOverdue(): Promise<WorkTimeAutoStopped[]> {
    return this.db.dbDrizzle.transaction(async (tx) => {
      const overdue = await tx
        .select({
          id: WorkTimeSessionsSchema.id,
          organizationId: WorkTimeSessionsSchema.organizationId,
          userId: WorkTimeSessionsSchema.userId,
          startedAt: WorkTimeSessionsSchema.startedAt,
          hours: OrganizationsSchema.timeTrackingAutostopHours,
        })
        .from(WorkTimeSessionsSchema)
        .innerJoin(OrganizationsSchema, eq(OrganizationsSchema.id, WorkTimeSessionsSchema.organizationId))
        .where(
          and(
            isNull(WorkTimeSessionsSchema.endedAt),
            isNotNull(OrganizationsSchema.timeTrackingAutostopHours),
            lt(WorkTimeSessionsSchema.startedAt, sql`now() - make_interval(hours => ${OrganizationsSchema.timeTrackingAutostopHours})`),
          ),
        )
      const stopped: WorkTimeAutoStopped[] = []
      for (const row of overdue) {
        const limitMs = Math.min(Math.max(row.hours ?? 0, 1) * 3_600_000, WORK_TIME_MAX_SESSION_MS)
        const closed = await this.stopAt({ tx, sessionId: row.id, endedAt: new Date(row.startedAt.getTime() + limitMs) })
        if (closed) stopped.push({ id: row.id, organizationId: row.organizationId, userId: row.userId })
      }
      return stopped
    })
  }

  private async stopAt(args: WorkTimeStopAtArgs): Promise<boolean> {
    const closed = await args.tx
      .update(WorkTimeSessionsSchema)
      .set({ endedAt: args.endedAt, autoStopped: true })
      .where(and(eq(WorkTimeSessionsSchema.id, args.sessionId), isNull(WorkTimeSessionsSchema.endedAt)))
      .returning({ id: WorkTimeSessionsSchema.id })
    if (closed.length === 0) return false
    await args.tx
      .delete(WorkTimeBreaksSchema)
      .where(and(eq(WorkTimeBreaksSchema.sessionId, args.sessionId), gte(WorkTimeBreaksSchema.startedAt, args.endedAt)))
    await args.tx
      .update(WorkTimeBreaksSchema)
      .set({ endedAt: args.endedAt })
      .where(
        and(
          eq(WorkTimeBreaksSchema.sessionId, args.sessionId),
          or(isNull(WorkTimeBreaksSchema.endedAt), gt(WorkTimeBreaksSchema.endedAt, args.endedAt)),
        ),
      )
    return true
  }



  private async insertBreaks(args: WorkTimeInsertBreaksArgs): Promise<void> {
    if (args.breaks.length === 0) return
    await args.tx
      .insert(WorkTimeBreaksSchema)
      .values(args.breaks.map((item) => ({ sessionId: args.sessionId, startedAt: item.startedAt, endedAt: item.endedAt })))
  }

  private async attachBreaks(args: WorkTimeAttachBreaksArgs): Promise<WorkTimeSessionWithBreaks[]> {
    if (args.sessions.length === 0) return []
    const executor = args.tx ?? this.db.dbDrizzle
    const breaks = await executor
      .select()
      .from(WorkTimeBreaksSchema)
      .where(inArray(WorkTimeBreaksSchema.sessionId, args.sessions.map((session) => session.id)))
      .orderBy(asc(WorkTimeBreaksSchema.startedAt))
    return args.sessions.map((session) => ({ session, breaks: breaks.filter((item) => item.sessionId === session.id) }))
  }

  private ownedBy(args: WorkTimeMemberArgs) {
    return and(eq(WorkTimeSessionsSchema.organizationId, args.organizationId), eq(WorkTimeSessionsSchema.userId, args.userId))
  }

  private isUniqueViolation(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const { code, cause } = error as { code?: string; cause?: { code?: string } }
    return code === WorkTimeRepository.PG_UNIQUE_VIOLATION || cause?.code === WorkTimeRepository.PG_UNIQUE_VIOLATION
  }
}
