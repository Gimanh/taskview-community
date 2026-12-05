import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { GoalsSchema, TasksAssigneeSchema, TasksSchema, type TasksSchemaTypeForSelect } from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import { TasksRepository } from './TasksRepository';
import type {
    TaskBulkAssignee,
    TaskBulkOrderArgs,
    TaskBulkOrderedRow,
    TaskBulkRemoveAssigneesArgs,
    TaskBulkRow,
    TaskBulkStatusUpdateArgs,
    TaskBulkStatusUpdateResult,
    TaskBulkUpdateArgs,
} from './task-bulk.types';

/**
 * Set-based queries of the bulk operations: every method touches all its tasks in one statement. History and the
 * completion date come from the row triggers of tasks.tasks, so they are written for each task as with a single edit.
 * Errors are thrown, not swallowed: the runner reports the tasks of the failed project as failed.
 */
export class TaskBulkRepository {
    private readonly db = Database.getInstance();

    private inOrderOf<Row extends TaskBulkOrderedRow>(args: TaskBulkOrderArgs<Row>): Row[] {
        const position = new Map(args.taskIds.map((taskId, index) => [taskId, index]));
        return [...args.rows].sort((left, right) => (position.get(left.id) ?? 0) - (position.get(right.id) ?? 0));
    }

    async fetchRows(taskIds: number[]): Promise<TaskBulkRow[]> {
        const rows = await this.db.dbDrizzle
            .select({
                id: TasksSchema.id,
                goalId: TasksSchema.goalId,
                startDate: TasksSchema.startDate,
                startTime: TasksSchema.startTime,
                statusId: TasksSchema.statusId,
            })
            .from(TasksSchema)
            .where(inArray(TasksSchema.id, taskIds));
        return this.inOrderOf({ taskIds, rows });
    }

    async fetchTasks(taskIds: number[]): Promise<TasksSchemaTypeForSelect[]> {
        if (taskIds.length === 0) return [];
        const rows = await this.db.dbDrizzle.select().from(TasksSchema).where(inArray(TasksSchema.id, taskIds));
        return this.inOrderOf({ taskIds, rows });
    }

    async updateFields(args: TaskBulkUpdateArgs): Promise<TasksSchemaTypeForSelect[]> {
        if (args.taskIds.length === 0) return [];
        const rows = await this.db.dbDrizzle.update(TasksSchema).set(args.changes).where(inArray(TasksSchema.id, args.taskIds)).returning();
        return this.inOrderOf({ taskIds: args.taskIds, rows });
    }

    /**
     * Moves the tasks into a kanban column. The ones that change column go on top of it, in the given order. The
     * place is taken from the lowest order of the project, and two requests reading it at the same moment would
     * hand out the same places and break the unique order of a column, so the project row is locked while the
     * places are computed and written.
     */
    async updateStatus(args: TaskBulkStatusUpdateArgs): Promise<TaskBulkStatusUpdateResult> {
        const orders = new Map<number, number>();
        if (args.taskIds.length === 0) return { updated: [], orders };

        return this.db.dbDrizzle.transaction(async (tx) => {
            await tx.select({ id: GoalsSchema.id }).from(GoalsSchema).where(eq(GoalsSchema.id, args.goalId)).for('no key update');

            if (args.movingIds.length > 0) {
                const [lowest] = await tx
                    .select({ order: sql<number | null>`MIN(${TasksSchema.kanbanOrder})` })
                    .from(TasksSchema)
                    .where(eq(TasksSchema.goalId, args.goalId));
                const first = (lowest?.order ?? 0) - TasksRepository.KANBAN_ORDER_GAP;
                for (const [index, taskId] of args.movingIds.entries()) orders.set(taskId, first - index * TasksRepository.KANBAN_ORDER_GAP);
            }

            const updated = await tx
                .update(TasksSchema)
                .set({ statusId: args.statusId, ...(orders.size > 0 ? { kanbanOrder: this.orderByTask(orders) } : {}) })
                .where(inArray(TasksSchema.id, args.taskIds))
                .returning();
            return { updated: this.inOrderOf({ taskIds: args.taskIds, rows: updated }), orders };
        });
    }

    private orderByTask(orders: Map<number, number>): SQL<number> {
        const branches = [...orders].map(([taskId, order]) => sql`WHEN ${taskId} THEN ${order}::integer`);
        return sql<number>`CASE ${TasksSchema.id} ${sql.join(branches, sql` `)} ELSE ${TasksSchema.kanbanOrder} END`;
    }

    async fetchAssignees(taskIds: number[]): Promise<TaskBulkAssignee[]> {
        return this.db.dbDrizzle
            .select({ taskId: TasksAssigneeSchema.taskId, collabUserId: TasksAssigneeSchema.collabUserId })
            .from(TasksAssigneeSchema)
            .where(inArray(TasksAssigneeSchema.taskId, taskIds));
    }

    async addAssignees(assignees: TaskBulkAssignee[]): Promise<void> {
        if (assignees.length === 0) return;
        await this.db.dbDrizzle.insert(TasksAssigneeSchema).values(assignees);
    }

    async removeAssignees(args: TaskBulkRemoveAssigneesArgs): Promise<void> {
        await this.db.dbDrizzle
            .delete(TasksAssigneeSchema)
            .where(and(inArray(TasksAssigneeSchema.taskId, args.taskIds), inArray(TasksAssigneeSchema.collabUserId, args.userIds)));
    }

    async deleteTasks(taskIds: number[]): Promise<number[]> {
        const deleted = await this.db.dbDrizzle.delete(TasksSchema).where(inArray(TasksSchema.id, taskIds)).returning({ id: TasksSchema.id });
        return this.inOrderOf({ taskIds, rows: deleted }).map((row) => row.id);
    }
}
