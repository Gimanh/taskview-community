import { GoalsSchema, TasksSchema, TasksStatusesSchema, type TasksSchemaTypeForSelect } from 'taskview-db-schemas';
import { Database } from '../../modules/db';
import type { GoalItemInDb } from '../../types/goal.type';
import { logError } from '../../utils/api';
import { updateQuery } from '../../utils/db-helper';
import type {
    KanbanColumnPlace,
    KanbanColumnPlacesArgs,
    KanbanDeleteStatusArgs,
    KanbanOrderGap,
    KanbanPlaceTaskArgs,
    KanbanReorderStatusesArgs,
    KanbanSpreadColumnArgs,
    KanbanStatusItemInDb,
    StatusBelongsToGoalArgs,
} from './types';
import { KANBAN_MIN_ORDER_GAP } from './kanban.config';
import { TasksRepository } from '../tasks/TasksRepository';
import { callWithCatch } from '../../utils/helpers';
import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';

export class KanbanRepository {
    private readonly db: Database;
    constructor() {
        this.db = Database.getInstance();
    }

    async getAllStatusesForGoal(goalId: GoalItemInDb['id']): Promise<KanbanStatusItemInDb[]> {
        if (!goalId) {
            return [];
        }

        const columns = await callWithCatch(() => this.db.dbDrizzle
            .select({
                id: TasksStatusesSchema.id,
                goal_id: TasksStatusesSchema.goalId,
                name: TasksStatusesSchema.name,
                view_order: TasksStatusesSchema.viewOrder,
            })
            .from(TasksStatusesSchema)
            .where(eq(TasksStatusesSchema.goalId, goalId))
            .orderBy(asc(TasksStatusesSchema.viewOrder), asc(TasksStatusesSchema.id)));

        return (columns ?? []).map((column) => ({ ...column, view_order: column.view_order ?? 0 }));
    }

    async reorderStatuses(args: KanbanReorderStatusesArgs): Promise<boolean> {
        const result = await callWithCatch(() => this.db.dbDrizzle.transaction(async (tx) => {
            for (const [index, statusId] of args.statusIds.entries()) {
                await tx
                    .update(TasksStatusesSchema)
                    .set({ viewOrder: index + 1 })
                    .where(and(eq(TasksStatusesSchema.id, statusId), eq(TasksStatusesSchema.goalId, args.goalId)));
            }
            return true;
        }));
        return result === true;
    }

    async updateNameFotStatus(
        id: KanbanStatusItemInDb['id'],
        name: KanbanStatusItemInDb['name'],
        viewOrder?: KanbanStatusItemInDb['view_order']
    ): Promise<boolean> {
        const isNumber = (value?: string | number) =>
            value !== undefined && value !== null && Number.isFinite(Number(value));

        const data = viewOrder
            ? { name, view_order: isNumber(viewOrder) && viewOrder ? +viewOrder : undefined }
            : { name };

        const queryData = updateQuery({
            table: 'tasks.statuses',
            data,
            where: { id },
        });

        const result = await this.db.query(queryData.query, queryData.args).catch(logError);

        if (!result) {
            return false;
        }

        return !!(result.rowCount && result.rowCount > 0);
    }

    /**
     * Deletes a column. Its tasks go to the backlog, and the places they held in the column may be taken there, so
     * they are put on top of the backlog first, in the order they had.
     */
    async deleteStatus(args: KanbanDeleteStatusArgs): Promise<boolean> {
        const result = await callWithCatch(() => this.db.dbDrizzle.transaction(async (tx) => {
            const top = await new TasksRepository().takeTopPlace({ tx, goalId: args.goalId });
            const tasks = await this.columnPlaces({ tx, goalId: args.goalId, columnId: args.id });
            if (tasks.length > 0) {
                const places = new Map(tasks.map((task, index) => [task.id, top - (tasks.length - 1 - index) * TasksRepository.KANBAN_ORDER_GAP]));
                await tx
                    .update(TasksSchema)
                    .set({ statusId: null, kanbanOrder: this.placeByTask(places) })
                    .where(inArray(TasksSchema.id, [...places.keys()]));
            }
            await tx.delete(TasksStatusesSchema).where(and(eq(TasksStatusesSchema.id, args.id), eq(TasksStatusesSchema.goalId, args.goalId)));
            return true;
        }));
        return result === true;
    }

    /**
     * Puts a task into a column at the place it was dropped at. The place is computed from the tasks that are in
     * the column at that moment, and two drops computing it at once would take the same one, so the project row
     * is locked from the reading of the column to the writing of the task.
     */
    async placeTask(args: KanbanPlaceTaskArgs): Promise<TasksSchemaTypeForSelect | null> {
        const result = await callWithCatch(() => this.db.dbDrizzle.transaction(async (tx) => {
            const top = await new TasksRepository().takeTopPlace({ tx, goalId: args.goalId });
            const column = (await this.columnPlaces({ tx, goalId: args.goalId, columnId: args.columnId })).filter((task) => task.id !== args.taskId);

            const above = column.findIndex((task) => task.id === args.prevTaskId);
            const below = column.findIndex((task) => task.id === args.nextTaskId);
            const index = above !== -1 ? above + 1 : below !== -1 ? below : 0;
            let [lower, upper] = [column[index - 1]?.kanbanOrder, column[index]?.kanbanOrder];

            if (lower !== undefined && upper !== undefined && !this.hasRoomBetween({ lower, upper })) {
                const spread = await this.spreadColumn({ tx, column });
                [lower, upper] = [spread[index - 1], spread[index]];
                await this.bumpColumnVersion({ tx, goalId: args.goalId, columnId: args.columnId });
            }

            const kanbanOrder =
                lower !== undefined && upper !== undefined
                    ? (lower + upper) / 2
                    : lower !== undefined
                      ? lower + TasksRepository.KANBAN_ORDER_GAP
                      : upper !== undefined
                        ? upper - TasksRepository.KANBAN_ORDER_GAP
                        : top;

            return tx
                .update(TasksSchema)
                .set({ statusId: args.columnId, kanbanOrder })
                .where(and(eq(TasksSchema.id, args.taskId), eq(TasksSchema.goalId, args.goalId)))
                .returning();
        }));
        return result?.[0] ?? null;
    }

    private hasRoomBetween(args: KanbanOrderGap): boolean {
        const middle = (args.lower + args.upper) / 2;
        return args.upper - args.lower >= KANBAN_MIN_ORDER_GAP && middle > args.lower && middle < args.upper;
    }

    private async columnPlaces(args: KanbanColumnPlacesArgs): Promise<KanbanColumnPlace[]> {
        const rows = await args.tx
            .select({ id: TasksSchema.id, kanbanOrder: TasksSchema.kanbanOrder })
            .from(TasksSchema)
            .where(and(
                eq(TasksSchema.goalId, args.goalId),
                args.columnId === null ? isNull(TasksSchema.statusId) : eq(TasksSchema.statusId, args.columnId),
                isNotNull(TasksSchema.kanbanOrder),
            ))
            .orderBy(asc(TasksSchema.kanbanOrder));
        return rows.map((row) => ({ id: row.id, kanbanOrder: row.kanbanOrder as number }));
    }

    // Every new place is above every old one, so no task takes a place another still holds while they are rewritten
    private async spreadColumn(args: KanbanSpreadColumnArgs): Promise<number[]> {
        const highest = args.column[args.column.length - 1].kanbanOrder;
        const places = new Map(args.column.map((task, index) => [task.id, highest + (index + 1) * TasksRepository.KANBAN_ORDER_GAP]));
        await args.tx
            .update(TasksSchema)
            .set({ kanbanOrder: this.placeByTask(places) })
            .where(inArray(TasksSchema.id, [...places.keys()]));
        return [...places.values()];
    }

    private placeByTask(places: Map<number, number>) {
        const branches = [...places].map(([taskId, place]) => sql`WHEN ${taskId} THEN ${place}::double precision`);
        return sql<number>`CASE ${TasksSchema.id} ${sql.join(branches, sql` `)} ELSE ${TasksSchema.kanbanOrder} END`;
    }

    private async bumpColumnVersion(args: KanbanColumnPlacesArgs): Promise<void> {
        if (args.columnId === null) {
            await args.tx.update(GoalsSchema).set({ backlogVersion: sql`${GoalsSchema.backlogVersion} + 1` }).where(eq(GoalsSchema.id, args.goalId));
            return;
        }
        await args.tx.update(TasksStatusesSchema).set({ columnVersion: sql`${TasksStatusesSchema.columnVersion} + 1` }).where(eq(TasksStatusesSchema.id, args.columnId));
    }

    async fetchStatus(id: KanbanStatusItemInDb['id']): Promise<KanbanStatusItemInDb | null> {
        const statusResult = await this.db
            .query<KanbanStatusItemInDb>('select * from tasks.statuses where id = $1;', [id])
            .catch(logError);
        if (!statusResult || statusResult.rows.length === 0) return null;
        return statusResult.rows[0];
    }

    async addStatus(
        name: KanbanStatusItemInDb['name'],
        goalId: GoalItemInDb['id']
    ): Promise<KanbanStatusItemInDb | null> {
        const addResult = await this.db
            .query<{ id: number }>('insert into tasks.statuses (name, goal_id) values ($1, $2) returning id;', [
                name,
                goalId,
            ])
            .catch(logError);
        if (!addResult) return null;
        return await this.fetchStatus(addResult.rows[0].id);
    }

    async getTasksOrderForColumnAndCursor(goalId: GoalItemInDb['id'], columnId: KanbanStatusItemInDb['id'] | null, cursor: number | null): Promise<({ id: number, kanbanOrder: number | null }[]) | null> {
        const conditions = [
            columnId === null ? isNull(TasksSchema.statusId) : eq(TasksSchema.statusId, columnId),
            eq(TasksSchema.goalId, goalId),
            ...(cursor !== null ? [lte(TasksSchema.kanbanOrder, cursor)] : []),
        ];
        const result = await callWithCatch(() => this.db.dbDrizzle.select({
            kanbanOrder: TasksSchema.kanbanOrder, id: TasksSchema.id
        }).from(TasksSchema).where(and(...conditions)).orderBy(asc(TasksSchema.kanbanOrder)));
        return result ?? null;
    }

    async getColumnVersion(goalId: GoalItemInDb['id'], columnId: KanbanStatusItemInDb['id'] | null): Promise<number | null> {
        if (columnId === null) {
            const result = await callWithCatch(() => this.db.dbDrizzle.select({ backlogVersion: GoalsSchema.backlogVersion })
                .from(GoalsSchema)
                .where(eq(GoalsSchema.id, goalId)));
            return result?.[0]?.backlogVersion ?? null;
        }

        const result = await callWithCatch(() => this.db.dbDrizzle.select({ columnVersion: TasksStatusesSchema.columnVersion })
            .from(TasksStatusesSchema)
            .where(eq(TasksStatusesSchema.id, columnId)));

        return result?.[0]?.columnVersion ?? null;
    }

    /** Validates payload references to a kanban column from other modules (recurrence templates, etc.). */
    async statusBelongsToGoal(args: StatusBelongsToGoalArgs): Promise<boolean> {
        const result = await callWithCatch(() => this.db.dbDrizzle
            .select({ id: TasksStatusesSchema.id })
            .from(TasksStatusesSchema)
            .where(and(eq(TasksStatusesSchema.id, args.statusId), eq(TasksStatusesSchema.goalId, args.goalId)))
            .limit(1));
        return !!result?.[0];
    }
}
