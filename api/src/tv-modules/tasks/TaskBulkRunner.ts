import type { AppUser } from '../../core/AppUser';
import { eventBus } from '../../core/EventBus';
import { $logger } from '../../modules/logget';
import { GoalPermissions, type GoalPermissionType } from '../../types/auth.types';
import { TaskBulkRepository } from './TaskBulkRepository';
import { TaskFieldPermissionsForEditOrCreation, type TaskForClientNew } from './tasks.server.types';
import type {
    TaskBulkAfterResponseArgs,
    TaskBulkArgs,
    TaskBulkAssignee,
    TaskBulkAssigneesOperation,
    TaskBulkChanges,
    TaskBulkDeadlineOperation,
    TaskBulkDeadlineSplit,
    TaskBulkFieldOperation,
    TaskBulkOperation,
    TaskBulkProjectArgs,
    TaskBulkProjectOutcome,
    TaskBulkReferenceArgs,
    TaskBulkResult,
    TaskBulkRow,
    TaskBulkSkipReason,
    TaskBulkSplitArgs,
    TaskBulkStatusOperation,
    TaskBulkUpdatedArgs,
} from './task-bulk.types';

/**
 * Applies one operation to many tasks with queries of its own: the tasks are loaded once, permissions and
 * references are checked once per project, and every project is written with one statement, so the number of
 * queries does not grow with the number of tasks. The events of a single edit are still emitted for every task,
 * after the response and one at a time, which keeps automations, webhooks, notifications and realtime unaware of
 * the difference.
 */
export class TaskBulkRunner {
    private readonly user: AppUser;
    private readonly repository = new TaskBulkRepository();

    constructor(user: AppUser) {
        this.user = user;
    }

    async run(args: TaskBulkArgs): Promise<TaskBulkResult> {
        const taskIds = [...new Set(args.taskIds)];
        const { operation } = args;
        const rows = await this.repository.fetchRows(taskIds);
        const projects = this.byProject(rows);
        const access = await this.user.permissionsFetcher.getAccessForGoals([...projects.keys()]);
        const required = this.requiredPermissions(operation);

        // forbidden also stands for a task that does not exist: telling the two apart would reveal other people's task ids
        const skipped = new Map<number, TaskBulkSkipReason>(taskIds.map((taskId) => [taskId, 'forbidden']));
        const updated = new Map<number, TaskForClientNew>();
        const deleted = new Set<number>();
        const completed: number[] = [];
        const events: TaskBulkProjectOutcome['events'] = [];

        for (const [goalId, projectRows] of projects) {
            const checker = access.checkerFor(goalId);
            if (required.length === 0 || !required.every((permission) => checker.hasPermissions(permission))) continue;

            const outcome = await this.applyToProject({ goalId, rows: projectRows, operation }).catch((error): TaskBulkProjectOutcome => {
                $logger.error(error, `Bulk task operation "${operation.type}" failed for project ${goalId}`);
                return { updated: [], deleted: [], rejected: 'failed', events: [] };
            });

            for (const row of projectRows) skipped.set(row.id, outcome.rejected ?? 'not_found');
            for (const taskId of outcome.deleted) {
                deleted.add(taskId);
                skipped.delete(taskId);
            }
            for (const task of await this.user.tasksManager.extendTasksWithTagsAndAssignees(outcome.updated)) {
                updated.set(task.id, task);
                skipped.delete(task.id);
                if (operation.type === 'complete') completed.push(task.id);
            }
            events.push(...outcome.events);
        }

        void this.afterResponse({ events, completed, operation });

        return {
            updated: taskIds.flatMap((taskId) => updated.get(taskId) ?? []),
            deleted: taskIds.filter((taskId) => deleted.has(taskId)),
            skipped: taskIds.flatMap((taskId) => {
                const reason = skipped.get(taskId);
                return reason ? [{ taskId, reason }] : [];
            }),
        };
    }

    // Runs after the answer is on its way. Events go out one at a time, each waiting for its handlers: sent all at
    // once, the notifications, webhooks and automations of a hundred tasks would occupy the whole connection pool
    private async afterResponse(args: TaskBulkAfterResponseArgs): Promise<void> {
        try {
            for (const emit of args.events) await emit();
            if (args.operation.type === 'complete' && args.completed.length > 0) {
                await this.user.integrationsManager.syncTasksCompleteChanged({ taskIds: args.completed, complete: args.operation.complete });
            }
        } catch (error) {
            $logger.error(error, `Bulk task operation "${args.operation.type}": follow-up work failed`);
        }
    }

    private byProject(rows: TaskBulkRow[]): Map<number, TaskBulkRow[]> {
        const projects = new Map<number, TaskBulkRow[]>();
        for (const row of rows) {
            const project = projects.get(row.goalId);
            if (project) project.push(row);
            else projects.set(row.goalId, [row]);
        }
        return projects;
    }

    private requiredPermissions(operation: TaskBulkOperation): GoalPermissionType[] {
        if (operation.type === 'delete') return [GoalPermissions.TASKS_CAN_DELETE];
        if (operation.type === 'assignees') return [GoalPermissions.TASKS_CAN_ASSIGN_USERS];
        const fields = Object.keys(this.fieldsOf(operation)) as (keyof typeof TaskFieldPermissionsForEditOrCreation)[];
        return fields.map((field) => TaskFieldPermissionsForEditOrCreation[field]);
    }

    private applyToProject(args: TaskBulkProjectArgs): Promise<TaskBulkProjectOutcome> {
        const { goalId, rows, operation } = args;
        switch (operation.type) {
            case 'delete':
                return this.deleteTasks(args);
            case 'assignees':
                return this.changeAssignees({ goalId, rows, operation });
            case 'deadline':
                return this.setDeadline({ goalId, rows, operation });
            case 'status':
                return this.moveToColumn({ goalId, rows, operation });
            default:
                return this.updateFields({ goalId, rows, operation });
        }
    }

    // Named field by field: validated input keeps undeclared keys, so the operation is never spread into an update
    private fieldsOf(operation: TaskBulkFieldOperation): TaskBulkChanges {
        switch (operation.type) {
            case 'deadline':
                return { endDate: operation.endDate };
            case 'priority':
                return { priorityId: operation.priorityId };
            case 'status':
                return { statusId: operation.statusId };
            case 'list':
                return { goalListId: operation.goalListId };
            case 'complete':
                return { complete: operation.complete };
        }
    }

    private async updateFields(args: TaskBulkProjectArgs<TaskBulkFieldOperation>): Promise<TaskBulkProjectOutcome> {
        const changes = this.fieldsOf(args.operation);
        if (await this.pointsOutsideProject({ goalId: args.goalId, changes })) return this.rejected('invalid');

        const updated = await this.repository.updateFields({ taskIds: args.rows.map((row) => row.id), changes });
        return this.updatedOutcome({ updated, changesOf: () => changes });
    }

    private async pointsOutsideProject(args: TaskBulkReferenceArgs): Promise<boolean> {
        const { goalListId, statusId } = args.changes;
        if (goalListId == null && statusId == null) return false;
        return this.user.tasksManager.repository.referencesOutsideGoal({ taskId: null, goalId: args.goalId, goalListId, statusId });
    }

    // Removing the deadline removes the whole schedule; a start that would come after the new deadline is dropped
    private async setDeadline(args: TaskBulkProjectArgs<TaskBulkDeadlineOperation>): Promise<TaskBulkProjectOutcome> {
        const { endDate } = args.operation;
        const taskIds = args.rows.map((row) => row.id);
        if (endDate === null) {
            const cleared: TaskBulkChanges = { startDate: null, startTime: null, endDate: null, endTime: null };
            return this.updatedOutcome({ updated: await this.repository.updateFields({ taskIds, changes: cleared }), changesOf: () => cleared });
        }

        const endTime = args.operation.endTime ?? null;
        const keep: TaskBulkChanges = { endDate, endTime };
        const drop: TaskBulkChanges = { ...keep, startDate: null, startTime: null };
        const split = this.splitByStart({ rows: args.rows, endDate, endTime });
        const withoutStart = new Set(split.withoutStart);

        const updated = [
            ...(await this.repository.updateFields({ taskIds: split.keepStart, changes: keep })),
            ...(await this.repository.updateFields({ taskIds: split.withoutStart, changes: drop })),
        ];
        return this.updatedOutcome({ updated, changesOf: (task) => (withoutStart.has(task.id) ? drop : keep) });
    }

    private splitByStart(args: TaskBulkSplitArgs): TaskBulkDeadlineSplit {
        const split: TaskBulkDeadlineSplit = { withoutStart: [], keepStart: [] };
        for (const row of args.rows) {
            const startDay = row.startDate ? String(row.startDate).slice(0, 10) : null;
            const startsAfterEnd =
                !!startDay &&
                (startDay > args.endDate ||
                    (startDay === args.endDate && !!row.startTime && !!args.endTime && row.startTime.slice(0, 5) > args.endTime.slice(0, 5)));
            (startsAfterEnd ? split.withoutStart : split.keepStart).push(row.id);
        }
        return split;
    }

    // A task that changes column goes to its top, as a single edit puts it; one that is already there keeps its place
    private async moveToColumn(args: TaskBulkProjectArgs<TaskBulkStatusOperation>): Promise<TaskBulkProjectOutcome> {
        const { statusId } = args.operation;
        if (await this.pointsOutsideProject({ goalId: args.goalId, changes: { statusId } })) return this.rejected('invalid');

        const { updated, orders } = await this.repository.updateStatus({
            goalId: args.goalId,
            taskIds: args.rows.map((row) => row.id),
            statusId,
            movingIds: args.rows.filter((row) => row.statusId !== statusId).map((row) => row.id),
        });
        return this.updatedOutcome({
            updated,
            changesOf: (task) => {
                const order = orders.get(task.id);
                return order === undefined ? { statusId } : { statusId, kanbanOrder: order };
            },
        });
    }

    private async changeAssignees(args: TaskBulkProjectArgs<TaskBulkAssigneesOperation>): Promise<TaskBulkProjectOutcome> {
        const { goalId, operation } = args;
        const taskIds = args.rows.map((row) => row.id);
        const userIds = [...new Set(operation.userIds)];

        if (operation.mode === 'add') {
            const members = await this.user.collaborationManager.repository.membersOfGoal({ goalId, userIds });
            if (!userIds.every((userId) => members.has(userId))) return this.rejected('invalid');
        }

        const assigned = this.assigneesByTask(await this.repository.fetchAssignees(taskIds));
        const changed = new Map<number, number[]>();
        const toAdd: TaskBulkAssignee[] = [];
        for (const taskId of taskIds) {
            const current = assigned.get(taskId) ?? [];
            const next =
                operation.mode === 'add'
                    ? [...new Set([...current, ...userIds])]
                    : current.filter((userId) => !userIds.includes(userId));
            if (next.length === current.length) continue;
            changed.set(taskId, next);
            for (const userId of next) if (!current.includes(userId)) toAdd.push({ taskId, collabUserId: userId });
        }

        if (operation.mode === 'add') await this.repository.addAssignees(toAdd);
        else if (changed.size > 0) await this.repository.removeAssignees({ taskIds: [...changed.keys()], userIds });

        const initiatorId = this.initiatorId();
        return {
            updated: await this.repository.fetchTasks(taskIds),
            deleted: [],
            events: [...changed].map(([taskId, next]) => () => eventBus.emitAndWait('task.assigneesChanged', { taskId, userIds: next, initiatorId })),
        };
    }

    private assigneesByTask(assignees: TaskBulkAssignee[]): Map<number, number[]> {
        const byTask = new Map<number, number[]>();
        for (const { taskId, collabUserId } of assignees) {
            const users = byTask.get(taskId);
            if (users) users.push(collabUserId);
            else byTask.set(taskId, [collabUserId]);
        }
        return byTask;
    }

    private async deleteTasks(args: TaskBulkProjectArgs): Promise<TaskBulkProjectOutcome> {
        const deleted = await this.repository.deleteTasks(args.rows.map((row) => row.id));
        const initiatorId = this.initiatorId();
        return {
            updated: [],
            deleted,
            events: deleted.map((taskId) => () => eventBus.emitAndWait('task.deleted', { taskId, goalId: args.goalId, initiatorId })),
        };
    }

    private updatedOutcome(args: TaskBulkUpdatedArgs): TaskBulkProjectOutcome {
        const initiatorId = this.initiatorId();
        return {
            updated: args.updated,
            deleted: [],
            events: args.updated.map((task) => () => eventBus.emitAndWait('task.updated', { task, changes: args.changesOf(task), initiatorId })),
        };
    }

    private rejected(reason: TaskBulkSkipReason): TaskBulkProjectOutcome {
        return { updated: [], deleted: [], rejected: reason, events: [] };
    }

    private initiatorId(): number {
        return this.user.getUserData()?.id as number;
    }
}
