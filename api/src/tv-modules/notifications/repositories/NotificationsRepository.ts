import { and, eq, desc, lt, sql, inArray } from 'drizzle-orm';
import { NotificationsSchema, TasksSchema, GoalsSchema, OrganizationsSchema, UsersSchema, type NotificationsSchemaTypeForSelect } from 'taskview-db-schemas';
import type {
    NotificationCreateArgs,
    NotificationEmailRecord,
    NotificationMarkAllReadArgs,
    NotificationMarkReadArgs,
    NotificationsFetchArgs,
} from '../types';
import { Database } from '../../../modules/db';
import { callWithCatch } from '../../../utils/helpers';

export class NotificationsRepository {
    private readonly db: Database;

    constructor() {
        this.db = Database.getInstance();
    }

    async create(data: NotificationCreateArgs): Promise<NotificationsSchemaTypeForSelect | false> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.insert(NotificationsSchema).values({
                userId: data.userId,
                taskId: data.taskId,
                type: data.type,
                title: data.title,
                body: data.body,
                commentId: data.commentId ?? null,
            }).returning()
        );
        if (!result) return false;
        return result[0];
    }

    async fetchByUser(args: NotificationsFetchArgs) {
        if (args.goalIds?.length === 0) return [];
        const limit = 30;
        const conditions = [eq(NotificationsSchema.userId, args.userId)];
        if (args.cursor) {
            conditions.push(lt(NotificationsSchema.id, args.cursor));
        }
        if (args.organizationId) {
            conditions.push(this.inOrganization(args.organizationId));
        }
        if (args.goalIds) {
            conditions.push(this.inGoals(args.goalIds));
        }
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.select({
                id: NotificationsSchema.id,
                userId: NotificationsSchema.userId,
                taskId: NotificationsSchema.taskId,
                type: NotificationsSchema.type,
                title: NotificationsSchema.title,
                body: NotificationsSchema.body,
                read: NotificationsSchema.read,
                createdAt: NotificationsSchema.createdAt,
                commentId: NotificationsSchema.commentId,
                goalId: TasksSchema.goalId,
                goalListId: TasksSchema.goalListId,
            })
                .from(NotificationsSchema)
                .leftJoin(TasksSchema, eq(NotificationsSchema.taskId, TasksSchema.id))
                .where(and(...conditions))
                .orderBy(desc(NotificationsSchema.id))
                .limit(limit)
        );
        return result || [];
    }

    async fetchForEmail(notificationId: number): Promise<NotificationEmailRecord | null> {
        const rows = await this.db.dbDrizzle.select({
            title: NotificationsSchema.title,
            body: NotificationsSchema.body,
            taskId: NotificationsSchema.taskId,
            email: UsersSchema.email,
        })
            .from(NotificationsSchema)
            .innerJoin(UsersSchema, eq(UsersSchema.id, NotificationsSchema.userId))
            .where(eq(NotificationsSchema.id, notificationId))
            .limit(1);
        return rows[0] ?? null;
    }

    async organizationSlug(organizationId: number): Promise<string | null> {
        const rows = await this.db.dbDrizzle.select({ slug: OrganizationsSchema.slug })
            .from(OrganizationsSchema)
            .where(eq(OrganizationsSchema.id, organizationId))
            .limit(1);
        return rows[0]?.slug ?? null;
    }

    async markRead(args: NotificationMarkReadArgs): Promise<boolean> {
        if (args.goalIds?.length === 0) return false;
        const conditions = [
            eq(NotificationsSchema.id, args.notificationId),
            eq(NotificationsSchema.userId, args.userId),
        ];
        if (args.goalIds) {
            conditions.push(this.inGoals(args.goalIds));
        }
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(NotificationsSchema)
                .set({ read: true })
                .where(and(...conditions))
        );
        return !!result;
    }

    async deleteByTaskAndType(taskId: number, type: string): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.delete(NotificationsSchema)
                .where(and(
                    eq(NotificationsSchema.taskId, taskId),
                    eq(NotificationsSchema.type, type),
                ))
        );
        return !!result;
    }

    async deleteOlderThanDays(days: number): Promise<boolean> {
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.delete(NotificationsSchema)
                .where(lt(NotificationsSchema.createdAt, sql`NOW() - INTERVAL '${sql.raw(String(days))} days'`))
        );
        return !!result;
    }

    async markAllRead(args: NotificationMarkAllReadArgs): Promise<boolean> {
        if (args.goalIds?.length === 0) return false;
        const conditions = [
            eq(NotificationsSchema.userId, args.userId),
            eq(NotificationsSchema.read, false),
        ];
        if (args.organizationId) {
            conditions.push(this.inOrganization(args.organizationId));
        }
        if (args.goalIds) {
            conditions.push(this.inGoals(args.goalIds));
        }
        const result = await callWithCatch(() =>
            this.db.dbDrizzle.update(NotificationsSchema)
                .set({ read: true })
                .where(and(...conditions))
        );
        return !!result;
    }

    private inOrganization(organizationId: number) {
        return inArray(
            NotificationsSchema.taskId,
            this.db.dbDrizzle
                .select({ id: TasksSchema.id })
                .from(TasksSchema)
                .innerJoin(GoalsSchema, eq(TasksSchema.goalId, GoalsSchema.id))
                .where(eq(GoalsSchema.organizationId, organizationId))
        );
    }

    private inGoals(goalIds: number[]) {
        return inArray(
            NotificationsSchema.taskId,
            this.db.dbDrizzle
                .select({ id: TasksSchema.id })
                .from(TasksSchema)
                .where(inArray(TasksSchema.goalId, goalIds))
        );
    }
}
