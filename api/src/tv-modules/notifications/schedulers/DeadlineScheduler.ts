import { eq, and, or, isNull, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { TasksSchema, TasksAssigneeSchema, GoalsSchema, CollaborationUsersSchema, UsersSchema } from 'taskview-db-schemas';
import { getJobQueue, cancelJobBySingletonKey } from '../../../core/JobQueue';
import { Database } from '../../../modules/db';
import { $logger } from '../../../modules/logget';
import { NotificationContentAudience } from '../NotificationContentAudience';
import { NotificationMessages } from '../NotificationMessages';
import { DeviceTokensRepository } from '../repositories/DeviceTokensRepository';
import {
    NotificationType,
    type DeadlineJobData,
    type DeadlineRecipient,
    type ScheduledDeliveryArgs,
    type StartJobData,
    type TaskWithDeadline,
} from '../types';
import { parseUtcTime, localHourToUtc, resolveStartMoment } from '../utils';

const DEADLINE_JOB = 'deadline-notification';
const START_JOB = 'task-start-notification';
const DEFAULT_MORNING_HOUR = 9;

export class DeadlineScheduler {
    private readonly deviceTokensRepo = new DeviceTokensRepository();

    async schedule(task: TaskWithDeadline, initiatorId?: number): Promise<void> {
        if (!task.endDate) return;

        let startAfter: Date | undefined;

        if (task.endTime) {
            const deadline = parseUtcTime(task.endDate, task.endTime);
            if (!deadline) return;
            startAfter = deadline > new Date() ? deadline : undefined;
        } else {
            const tz = task.owner ? await this.deviceTokensRepo.getTimezoneByUserId(task.owner) : null;
            const deadlineDay = tz
                ? localHourToUtc(task.endDate, DEFAULT_MORNING_HOUR, tz)
                : new Date(`${task.endDate}T00:00:00Z`);
            startAfter = deadlineDay > new Date() ? deadlineDay : undefined;
        }

        const organizationId = await this.resolveOrganizationId(Database.getInstance(), task.goalId);

        const data: DeadlineJobData = {
            taskId: task.id,
            description: task.description ?? '',
            goalId: task.goalId,
            goalListId: task.goalListId,
            organizationId,
            endDate: task.endDate,
            endTime: task.endTime,
            initiatorId: initiatorId ?? null,
            immediate: !startAfter,
        };

        $logger.info(`[DeadlineScheduler] Scheduling task=${task.id} at=${startAfter?.toISOString() ?? 'immediate'}`);

        await getJobQueue().send(DEADLINE_JOB, data, {
            startAfter,
            singletonKey: this.singletonKey(task.id),
        });
    }

    async cancel(taskId: number): Promise<void> {
        await cancelJobBySingletonKey(DEADLINE_JOB, this.singletonKey(taskId));
    }

    async scheduleStart(task: TaskWithDeadline): Promise<void> {
        await this.cancelStart(task.id);

        const startAt = resolveStartMoment({ task, now: new Date() });
        if (!startAt || !task.startDate || !task.startTime) return;

        const data: StartJobData = {
            taskId: task.id,
            description: task.description ?? '',
            goalId: task.goalId,
            goalListId: task.goalListId,
            organizationId: await this.resolveOrganizationId(Database.getInstance(), task.goalId),
            startDate: task.startDate,
            startTime: task.startTime,
        };

        $logger.info(`[DeadlineScheduler] Scheduling start task=${task.id} at=${startAt.toISOString()}`);

        await getJobQueue().send(START_JOB, data, {
            startAfter: startAt,
            singletonKey: this.startSingletonKey(task.id),
        });
    }

    async cancelStart(taskId: number): Promise<void> {
        await cancelJobBySingletonKey(START_JOB, this.startSingletonKey(taskId));
    }

    async registerWorker(): Promise<void> {
        const boss = getJobQueue();
        const db = Database.getInstance();

        await this.registerStartWorker();
        await boss.createQueue(DEADLINE_JOB);

        await boss.work<DeadlineJobData>(DEADLINE_JOB, async ([job]) => {
            const { taskId, description, goalId, goalListId, organizationId, endDate, endTime, initiatorId, immediate } = job.data;

            if (!taskId) return;
            $logger.info(`[DeadlineScheduler] Worker: job=${job.id} task=${taskId}`);

            const task = await db.dbDrizzle
                .select({ owner: TasksSchema.owner, endDate: TasksSchema.endDate, endTime: TasksSchema.endTime })
                .from(TasksSchema)
                .where(and(eq(TasksSchema.id, taskId), or(eq(TasksSchema.complete, false), isNull(TasksSchema.complete))));

            if (task.length === 0) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: not found or completed`);
                return;
            }

            if (task[0].endDate !== endDate || task[0].endTime !== endTime) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: stale job, deadline changed`);
                return;
            }

            let recipients = await this.resolveRecipients(db, taskId, goalId, task[0].owner);
            if (!recipients || recipients.length === 0) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: no recipients`);
                return;
            }

            if (immediate && initiatorId) {
                recipients = recipients.filter((r) => r.userId !== initiatorId);
            }

            if (recipients.length === 0) return;

            const tz = task[0].owner ? await this.deviceTokensRepo.getTimezoneByUserId(task[0].owner) : 'UTC';

            await this.deliver({
                taskId,
                goalId,
                goalListId,
                organizationId,
                description,
                recipients,
                buildMessage: (text) => NotificationMessages.deadline(text, endDate, endTime, tz),
            });
        });
    }

    private async registerStartWorker(): Promise<void> {
        const boss = getJobQueue();
        const db = Database.getInstance();

        await boss.createQueue(START_JOB);

        await boss.work<StartJobData>(START_JOB, async ([job]) => {
            const { taskId, description, goalId, goalListId, organizationId, startDate, startTime } = job.data;

            if (!taskId) return;
            $logger.info(`[DeadlineScheduler] Start worker: job=${job.id} task=${taskId}`);

            const task = await db.dbDrizzle
                .select({ owner: TasksSchema.owner, startDate: TasksSchema.startDate, startTime: TasksSchema.startTime })
                .from(TasksSchema)
                .where(and(eq(TasksSchema.id, taskId), or(eq(TasksSchema.complete, false), isNull(TasksSchema.complete))));

            if (task.length === 0) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: not found or completed`);
                return;
            }

            if (task[0].startDate !== startDate || task[0].startTime !== startTime) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: stale job, start changed`);
                return;
            }

            const recipients = await this.resolveRecipients(db, taskId, goalId, task[0].owner);
            if (!recipients || recipients.length === 0) {
                $logger.info(`[DeadlineScheduler] Task ${taskId}: no recipients`);
                return;
            }

            const timezone = task[0].owner ? await this.deviceTokensRepo.getTimezoneByUserId(task[0].owner) : 'UTC';

            await this.deliver({
                taskId,
                goalId,
                goalListId,
                organizationId,
                description,
                recipients,
                buildMessage: (text) => NotificationMessages.start({ description: text, startDate, startTime, timezone }),
            });
        });
    }

    private async deliver({ taskId, goalId, goalListId, organizationId, description, recipients, buildMessage }: ScheduledDeliveryArgs): Promise<void> {
        const { canWatch, cannotWatch } = await NotificationContentAudience.notify({
            goalId,
            taskId,
            recipients,
            type: NotificationType.DEADLINE,
            description,
            buildMessage,
            meta: { goalId, goalListId, organizationId: organizationId ?? null },
        });
        $logger.info(`[DeadlineScheduler] Task ${taskId}: sent to content=[${canWatch.join(',')}] generic=[${cannotWatch.join(',')}]`);
    }

    private singletonKey(taskId: number): string {
        return `deadline-${taskId}`;
    }

    private startSingletonKey(taskId: number): string {
        return `task-start-${taskId}`;
    }

    private async resolveOrganizationId(db: Database, goalId: number): Promise<number | null> {
        const result = await db.dbDrizzle
            .select({ organizationId: GoalsSchema.organizationId })
            .from(GoalsSchema)
            .where(eq(GoalsSchema.id, goalId))
            .limit(1);
        return result[0]?.organizationId ?? null;
    }

    private async resolveRecipients(db: Database, taskId: number, goalId: number, taskOwner: number | null): Promise<DeadlineRecipient[] | null> {
        const authUsers = alias(UsersSchema, 'auth_users');

        try {
            const [assignees, goal] = await Promise.all([
                db.dbDrizzle
                    .select({ userId: authUsers.id })
                    .from(TasksAssigneeSchema)
                    .innerJoin(CollaborationUsersSchema, eq(TasksAssigneeSchema.collabUserId, CollaborationUsersSchema.id))
                    .innerJoin(authUsers, eq(CollaborationUsersSchema.email, authUsers.email))
                    .where(eq(TasksAssigneeSchema.taskId, taskId)),
                db.dbDrizzle
                    .select({ owner: GoalsSchema.owner })
                    .from(GoalsSchema)
                    .where(eq(GoalsSchema.id, goalId)),
            ]);

            const ids = new Set<number>();
            if (taskOwner) ids.add(taskOwner);
            for (const r of assignees) ids.add(r.userId);
            if (goal[0]) ids.add(goal[0].owner);
            if (ids.size === 0) return [];

            // Emails are needed to resolve per-recipient goal permissions (role join keys on email).
            return await db.dbDrizzle
                .select({ userId: UsersSchema.id, email: UsersSchema.email })
                .from(UsersSchema)
                .where(inArray(UsersSchema.id, [...ids]));
        } catch (err) {
            $logger.error(err, '[DeadlineScheduler] Failed to resolve recipients');
            return null;
        }
    }
}
