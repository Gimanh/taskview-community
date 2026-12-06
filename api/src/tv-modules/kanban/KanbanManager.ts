import type { AppUser } from '../../core/AppUser';
import { eventBus } from '../../core/EventBus';
import type { TaskForClientNew } from '../tasks/tasks.server.types';
import { KanbanRepository } from './KanbanRepository';
import {
    type DeleteKanbanStatus,
    type KanbanAddStatus,
    type KanbanArgFetchTasksForColumn,
    type KanbanArgFilters,
    type KanbanArgGetTasksOrderForColumnAndCursor,
    type KanbanArgUpdateTasksOrder,
    type KanbanReorderStatusesArgs,
    type KanbanReorderStatusesResult,
    type KanbanStatusForClient,
    KanbanStatusToClientSchema,
    type UpdateKanbanStatus,
} from './types';

export class KanbanManager {
    protected readonly user: AppUser;
    public readonly repository: KanbanRepository;

    constructor(appUser: AppUser) {
        this.user = appUser;
        this.repository = new KanbanRepository();
    }

    async getAllStatusesForGoal(goalId: number): Promise<KanbanStatusForClient[]> {
        const statuses = await this.repository.getAllStatusesForGoal(goalId);
        return statuses.map((stat) => KanbanStatusToClientSchema.parse(stat));
    }

    async reorderStatuses(args: KanbanReorderStatusesArgs): Promise<KanbanReorderStatusesResult> {
        const currentIds = new Set((await this.repository.getAllStatusesForGoal(args.goalId)).map((s) => s.id));
        const requestedIds = new Set(args.statusIds);
        const isFullOrder =
            requestedIds.size === args.statusIds.length &&
            requestedIds.size === currentIds.size &&
            args.statusIds.every((id) => currentIds.has(id));
        if (!isFullOrder) return { ok: false, reason: 'invalid_order' };

        if (!(await this.repository.reorderStatuses(args))) return { ok: false, reason: 'save_failed' };

        return { ok: true, statuses: await this.getAllStatusesForGoal(args.goalId) };
    }

    async updateStatus(data: UpdateKanbanStatus) {
        return await this.repository.updateNameFotStatus(data.id, data.name, data.viewOrder);
    }

    async deleteStatus(data: DeleteKanbanStatus) {
        const status = await this.repository.fetchStatus(data.id);
        const deleted = !!status && (await this.repository.deleteStatus({ id: status.id, goalId: status.goal_id }));
        if (status && deleted) {
            eventBus.emit('kanban.statusDeleted', {
                statusId: status.id,
                goalId: status.goal_id,
                initiatorId: this.user.getUserData()?.id as number,
            });
        }
        return deleted;
    }

    async addStatus(data: KanbanAddStatus): Promise<KanbanStatusForClient | null> {
        const status = await this.repository.addStatus(data.name, data.goalId);
        if (!status) {
            return null;
        }

        return KanbanStatusToClientSchema.parse(status);
    }

    async fetchTasksForColumn(data: KanbanArgFetchTasksForColumn & { filters?: KanbanArgFilters }): Promise<{ tasks: TaskForClientNew[], nextCursor: string | number | null, columnVersion: number | null }> {
        const [tasks, columnVersion] = await Promise.all([
            this.user.tasksManager.fetchTasksForKanbanColumn(data),
            this.repository.getColumnVersion(data.goalId, data.columnId)
        ]);
        return { tasks: tasks.tasks, nextCursor: tasks.nextCursor, columnVersion };
    }

    async getTasksOrderForColumnAndCursor(data: KanbanArgGetTasksOrderForColumnAndCursor): Promise<{ tasks: ({ id: number, kanbanOrder: number | null }[]) | null, columnVersion: number | null }> {
        return {
            tasks: await this.repository.getTasksOrderForColumnAndCursor(data.goalId, data.columnId, data.cursor),
            columnVersion: await this.repository.getColumnVersion(data.goalId, data.columnId)
        };
    }

    async updateTasksOrderAndColumn(data: KanbanArgUpdateTasksOrder): Promise<{ tasks: { id: number, kanbanOrder: number | null }[], columnVersion: number | null } | null> {
        const previous = await this.user.tasksManager.repository.fetchTaskByIdNew(data.taskId);
        if (!previous || previous.goalId !== data.goalId) return null;
        if (data.columnId !== null) {
            const columns = await this.repository.getAllStatusesForGoal(data.goalId);
            if (!columns.some((column) => column.id === data.columnId)) return null;
        }

        const task = await this.repository.placeTask(data);
        if (task && previous.statusId !== task.statusId) {
            eventBus.emit('task.updated', {
                task,
                changes: { statusId: task.statusId, kanbanOrder: task.kanbanOrder },
                initiatorId: this.user.getUserData()?.id as number,
            });
        }

        const result = await this.repository.getTasksOrderForColumnAndCursor(
            data.goalId,
            data.columnId,
            null
        );

        return {
            tasks: result ?? [],
            columnVersion: await this.repository.getColumnVersion(data.goalId, data.columnId)
        };
    }
}
