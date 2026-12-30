import type { TasksSchemaTypeForSelect } from 'taskview-db-schemas';
import type { AppUser } from '../../core/AppUser';
import { $logger } from '../../modules/logget';
import { eventBus } from '../../core/EventBus';
import { GoalPermissions } from '../../types/auth.types';
import type {
    AddTaskArg,
    FetchAssignedUsersArg,
    // FetchSubtasksArg,
    // FetchTaskHistoryArg,
    FetchTasksArg,
    MoveTaskArg,
    TaskDatesFromDb,
    TaskFetchTaskById,
    // TaskRecoverHistoryStateArg,
    TasksUpdateStatusId,
    TaskUpdateAmount,
    TaskUpdateOrders,
    TaskUpdateTransactionType,
    UpdatePriorityArg,
    UpdateTaskAssigneeArg,
    UpdateTaskCheckedArg,
    UpdateTaskDeadlineArg,
    UpdateTaskDescriptionArg,
    UpdateTaskNoteArg,
} from '../../types/tasks.types';
import { TaskItemForClient } from './TaskItemForClient';
import { FileDuplicator } from '../files/FileDuplicator';
import { FileQuotaResolver } from '../files/FileQuotaResolver';
import { FileStorageFactory } from '../files/storage/FileStorageFactory';
import { TaskMovePlanner } from './TaskMovePlanner';
import { TaskMoveRepository } from './TaskMoveRepository';
import { TaskNoteFileCopier } from './TaskNoteFileCopier';
import { TaskNoteFilesPlanner } from './TaskNoteFilesPlanner';
import { TasksRepository } from './TasksRepository';
import type { TaskArgMove, TaskMoveOutcome, TaskMovePreviewDto } from './task-move.types';
import { FilesRepository } from '../files/FilesRepository';
import {
    type TaskAddResult,
    type TaskArgAdd,
    type TaskArgDelete,
    type TaskArgFetchTaskByIdNew,
    type TaskArgFetchTaskHistory,
    type TaskArgFetchTasksNew,
    type TaskArgRestoreTaskHistory,
    type TaskArgUpdate,
    type TaskForClientNew,
    type TaskUpdateResult,
    type TaskWithParent,
    type TasksArgToggleTaskUsers,
} from './tasks.server.types';
import type { KanbanArgFetchTasksForColumn, KanbanArgFilters } from '../kanban/types';
import { GoalPermissionsFetcher } from '../../core/GoalPermissionsFetcher';
import { hideUnwatchableTaskFields } from './task-field-visibility';

export class TasksManager {
    public readonly repository: TasksRepository;
    private readonly user: AppUser;

    constructor(user: AppUser) {
        this.user = user;
        this.repository = new TasksRepository();
    }

    /** @deprecated */
    async fetchTaskById(data: TaskFetchTaskById): Promise<TaskItemForClient | null> {
        const task = await this.repository.fetchTaskById(data.taskId);
        if (!task) return null;
        const tags = await this.repository.fetchTagsForTasks([task.id]);

        let tagIds: number[] = [];
        if (tags) {
            tagIds = tags.map((t) => t.tag_id);
        }

        return new TaskItemForClient(task, tagIds) ?? null;
    }

    /** @deprecated */
    async updateOrdersForTask(orderData: TaskUpdateOrders): Promise<boolean> {
        return this.repository.updateOrdersForTask(orderData);
    }

    /** @deprecated */
    async fetchAllTasks(data: FetchTasksArg): Promise<TaskItemForClient[]> {
        const tasks = await this.repository.fetchAllTasks(data);

        if (!tasks) {
            return [];
        }

        const tagsMap: Record<number, number[]> = {};
        const ids = tasks.map((t) => t.id);

        const tags = await this.repository.fetchTagsForTasks(ids);

        if (tags) {
            tags.forEach((item) => {
                if (!tagsMap[item.task_id]) {
                    tagsMap[item.task_id] = [];
                }
                tagsMap[item.task_id].push(item.tag_id);
            });
        }

        const assigneesMap: Record<number, number[]> = {};

        (await this.repository.fetchTaskAssigneeForTasks(ids)).forEach((a) => {
            if (!assigneesMap[a.task_id]) {
                assigneesMap[a.task_id] = [];
            }
            assigneesMap[a.task_id].push(a.collab_user_id);
        });

        const tasksForClient = tasks.map((t) => new TaskItemForClient(t, tagsMap[t.id], null, assigneesMap[t.id]));

        return tasksForClient;
    }

    async fetchTasks(data: FetchTasksArg): Promise<TaskItemForClient[]> {
        const tasks = await this.repository.fetchTasks(data);

        if (!tasks) {
            return [];
        }

        const tagsMap: Record<number, number[]> = {};
        const ids = tasks.map((t) => t.id);

        const tags = await this.repository.fetchTagsForTasks(ids);

        if (tags) {
            tags.forEach((item) => {
                if (!tagsMap[item.task_id]) {
                    tagsMap[item.task_id] = [];
                }
                tagsMap[item.task_id].push(item.tag_id);
            });
        }

        const assigneesMap: Record<number, number[]> = {};

        (await this.repository.fetchTaskAssigneeForTasks(ids)).forEach((a) => {
            if (!assigneesMap[a.task_id]) {
                assigneesMap[a.task_id] = [];
            }
            assigneesMap[a.task_id].push(a.collab_user_id);
        });

        const tasksForClient = tasks.map((t) => new TaskItemForClient(t, tagsMap[t.id], null, assigneesMap[t.id]));

        return tasksForClient;
    }

    async addTask(arg: AddTaskArg): Promise<TaskItemForClient | false> {
        const task = await this.repository.addTask(arg, this.user.getUserData()?.id as number);

        if (!task) {
            return false;
        }

        return new TaskItemForClient(task);
    }

    async updateChecked(arg: UpdateTaskCheckedArg): Promise<TaskItemForClient | false> {
        const task = await this.repository.updateTaskComplete(arg.taskId, arg.complete);

        if (!task) return false;

        // Sync task completion state to linked GitHub/GitLab issue
        this.user.integrationsManager.onTaskCompleteChanged(arg.taskId, arg.complete).catch(() => { });

        return new TaskItemForClient(task);
    }

    /** @deprecated use deleteTaskNew instead */
    async deleteTask(taskId: number): Promise<boolean> {
        return await this.repository.deleteTask(taskId);
    }

    async updateDescription(arg: UpdateTaskDescriptionArg) {
        const task = await this.repository.updateTaskDescription(arg.taskId, arg.description);

        if (!task) {
            return false;
        }

        return new TaskItemForClient(task);
    }

    async updateTaskNote(arg: UpdateTaskNoteArg): Promise<boolean> {
        return await this.repository.updateTaskNote(arg.taskId, arg.note);
    }

    async updateDeadline(data: UpdateTaskDeadlineArg): Promise<TaskDatesFromDb | false> {
        const result = await this.repository.updateTaskDate(data.taskId, data.data, data.status);
        if (!result) {
            $logger.error(data, `Can not update task dates`);
        }
        return await this.repository.getTaskDeadlineDates(data.taskId);
    }

    // /** @deprecated */
    // async fetchSubtasks(data: FetchSubtasksArg): Promise<TaskItemForClient[]> {
    //     const subtasks = await this.repository.fetchSubtasks(data.taskId);
    //     return subtasks.map((t) => new TaskItemForClient(t));
    // }

    async updatePriority(data: UpdatePriorityArg): Promise<boolean> {
        return await this.repository.updatePriority(data.taskId, data.priorityId);
    }

    async moveTask(data: MoveTaskArg): Promise<boolean> {
        if (data.listId !== null) {
            const listIds = await this.repository.fetchAllowedListIdsForTask(data.taskId);
            if (!listIds.includes(data.listId)) return false;
        }

        return await this.repository.moveTask(data.taskId, data.listId);
    }

    async fetchAssignedUsers(data: FetchAssignedUsersArg) {
        return await this.repository.fetchTaskAssignee(data.taskId);
    }

    async fetchTaskHistory(
        data: TaskArgFetchTaskHistory
    ): Promise<(TasksSchemaTypeForSelect & { historyId: number | null })[]> {
        const history = await this.repository.fetchTaskHistory(data.taskId);

        if (!history || history.length === 0) return [];

        const toCamel = (str: string) => str.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

        const normalizeKeys = <T extends object>(obj: T): any =>
            Object.fromEntries(
                Object.entries(obj).map(([k, v]) => [toCamel(k), v && typeof v === 'object' ? normalizeKeys(v) : v])
            );

        // Rights of the task as it is now: a snapshot may still name a project the task was moved out of
        const checker = await this.user.permissionsFetcher.getPermissionsForType(
            data.taskId,
            GoalPermissionsFetcher.PERMISSION_TYPE_FOR_TASK
        );

        return history.map((item) =>
            hideUnwatchableTaskFields({ task: normalizeKeys({ ...item.task, history_id: item.history_id }), checker })
        );
    }

    async recoverTaskHistory(data: TaskArgRestoreTaskHistory) {
        return await this.repository.recoveryTaskHistory(data.historyId, data.taskId);
    }

    async updateTaskAssignee(data: UpdateTaskAssigneeArg) {
        const result = await this.repository.updateTaskAssignee(data.taskId, data.usersIds);
        if (!result) {
            $logger.error('Can not update task assignee');
            return false;
        }
        return data.usersIds;
    }

    async updateTaskStatusId(data: TasksUpdateStatusId): Promise<boolean> {
        const result = await this.repository.updateTaskStatusId(data);
        if (!result) {
            $logger.error(`Can not update task statusId ${data}`);
        }
        return result;
    }

    async updateAmount(data: TaskUpdateAmount): Promise<boolean> {
        return await this.repository.updateAmount(data);
    }

    async updateTransactionType(data: TaskUpdateTransactionType): Promise<boolean> {
        return await this.repository.updateTransactionType(data);
    }

    async updateTask(data: TaskArgUpdate): Promise<TaskUpdateResult> {
        const currentTask = await this.repository.fetchTaskByIdNew(data.id);
        if (!currentTask) return { ok: false, reason: 'not_found' };

        const foreign = await this.repository.referencesOutsideGoal({
            taskId: data.id,
            goalId: currentTask.goalId,
            goalListId: data.goalListId,
            statusId: data.statusId,
            parentId: data.parentId,
        });
        if (foreign) return { ok: false, reason: 'foreign_reference' };

        const changesColumn = data.statusId !== undefined && currentTask.statusId !== data.statusId;
        const task = changesColumn
            ? await this.repository.updateTaskAtTop({ data, goalId: currentTask.goalId })
            : await this.repository.updateTask(data);
        if (!task) return { ok: false, reason: 'not_found' };
        if (changesColumn) data.kanbanOrder = task.kanbanOrder ?? undefined;

        let syncFailed = false;
        if (data.complete !== undefined) {
            const synced = await this.user.integrationsManager.onTaskCompleteChanged(data.id, data.complete).catch(() => false);
            if (!synced) syncFailed = true;
        }

        const { id, ...changes } = data;
        eventBus.emit('task.updated', {
            task,
            changes,
            initiatorId: this.user.getUserData()?.id as number,
        });

        const tasks = await this.extendTasksWithTagsAndAssignees([task]);
        const result = tasks[0] ?? null;
        if (!result) return { ok: false, reason: 'not_found' };
        return { ok: true, task: result, syncFailed: syncFailed || undefined };
    }

    async fetchTasksNew(data: TaskArgFetchTasksNew) {
        const checker = await this.user.permissionsFetcher.getCheckerForGoal(data.goalId);
        const canWatchSubtasks = checker.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_SUBTASKS);
        const searchSubtasks = !!data.searchText && canWatchSubtasks;
        const includeSubtasks = !!data.includeSubtasks && canWatchSubtasks;
        const criteria = await this.withVisibleCriteria(data);
        const tasks = await this.repository.fetch({ criteria, searchSubtasks, includeSubtasks });
        if (!tasks) return [];
        const extended = await this.extendTasksWithTagsAndAssignees(tasks);
        const listed = data.includeSubtasks ? await this.withParents(extended) : extended;
        if (!data.searchText) return listed;

        const matched = searchSubtasks
            ? await this.repository.fetchMatchingSubtaskIds({ taskIds: tasks.map((task) => task.id), searchText: data.searchText })
            : new Map<number, number[]>();
        return listed.map((task) => ({ ...task, matchedSubtaskIds: matched.get(task.id) ?? [] }));
    }

    // The calendars show subtasks among the other tasks, so each one names its parent
    async withParents(tasks: TaskForClientNew[]): Promise<TaskWithParent[]> {
        const parents = await this.repository.fetchParents(tasks.flatMap((task) => task.parentId ?? []));
        return tasks.map((task) => ({
            ...task,
            parent: task.parentId === null ? null : (parents.get(task.parentId) ?? null),
        }));
    }

    // Filtering or sorting by a field the user can't see would reveal its values, so those criteria are dropped
    private async withVisibleCriteria(data: TaskArgFetchTasksNew): Promise<TaskArgFetchTasksNew> {
        const checker = await this.user.permissionsFetcher.getCheckerForGoal(data.goalId);
        const canSeePriority = checker.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_PRIORITY);
        const canSeeAssignees = checker.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_ASSIGNED_USERS);
        const canSeeTags = checker.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_TAGS);
        if (canSeePriority && canSeeAssignees && canSeeTags) return data;

        const filters = data.filters && {
            ...data.filters,
            ...(canSeePriority ? {} : { priority: undefined, priorities: undefined }),
            ...(canSeeAssignees ? {} : { selectedUser: undefined, assignees: undefined }),
            ...(canSeeTags ? {} : { selectedTags: undefined }),
        };
        return {
            ...data,
            filters,
            ...(canSeePriority ? {} : { sortBy: 'date' as const, afterPriority: undefined }),
        };
    }

    async fetchTaskByIdNew(data: TaskArgFetchTaskByIdNew) {
        const task = await this.repository.fetchTaskByIdNew(data.taskId);
        if (!task) return null;
        const extendedTask = await this.extendTasksWithTagsAndAssignees([task]);
        return extendedTask[0] ?? null;
    }

    /** Public: other modules returning task rows (e.g. recurrence) gate fields through the same cleaner. */
    async cleanTaskFieldsRegardPermissions(task: TasksSchemaTypeForSelect): Promise<TasksSchemaTypeForSelect> {
        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        return hideUnwatchableTaskFields({ task, checker });
    }

    /**
     * //TODO CHECK PERMISSIONS FOR ALL FIELDS OF TASK
     * Extend tasks with tags and assignees
     * @param tasks
     * @returns
     */
    async extendTasksWithTagsAndAssignees(
        tasks: TasksSchemaTypeForSelect[],
        justCreated: boolean = false
    ): Promise<TaskForClientNew[]> {
        if (!tasks || tasks.length === 0) {
            return [];
        }

        if (justCreated) {
            // TODO check permissions for task field here
            return await Promise.all(
                tasks.map(async (t) => ({
                    ...(await this.cleanTaskFieldsRegardPermissions(t)),
                    tags: [],
                    assignedUsers: [],
                    historyId: null,
                    subtasks: [],
                    filesCount: 0,
                }))
            );
        }

        const tagsMap = new Map<number, number[]>();
        const assigneesMap = new Map<number, number[]>();
        const ids = tasks.map((t) => t.id);

        const taskPermissions = await this.user.permissionsFetcher.getCheckerForGoal(tasks[0].goalId);

        const [tags, assignees, filesCount, subtasks] = await Promise.all([
            taskPermissions.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_TAGS)
                ? this.repository.fetchTagsForTasks(ids)
                : Promise.resolve([]),
            taskPermissions.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_ASSIGNED_USERS)
                ? this.repository.fetchTaskAssigneeForTasks(ids)
                : Promise.resolve([]),
            taskPermissions.hasPermissions(GoalPermissions.FILE_CAN_VIEW)
                ? new FilesRepository().countForTasks(ids)
                : Promise.resolve(new Map<number, number>()),
            taskPermissions.hasPermissions(GoalPermissions.TASKS_CAN_WATCH_SUBTASKS)
                ? this.repository.fetchSubtasksForTasks(ids)
                : Promise.resolve(new Map<number, TasksSchemaTypeForSelect[]>()),
        ]);

        tags.forEach((item) => {
            if (!tagsMap.get(item.task_id)) {
                tagsMap.set(item.task_id, []);
            }
            tagsMap.get(item.task_id)?.push(item.tag_id);
        });

        assignees.forEach((a) => {
            if (!assigneesMap.get(a.task_id)) {
                assigneesMap.set(a.task_id, []);
            }
            assigneesMap.get(a.task_id)?.push(a.collab_user_id);
        });

        return await Promise.all(
            tasks.map(async (t) => ({
                ...(await this.cleanTaskFieldsRegardPermissions(t)),
                tags: tagsMap.get(t.id) || [],
                assignedUsers: assigneesMap.get(t.id) || [],
                historyId: null,
                filesCount: filesCount.get(t.id) ?? 0,
                //subtasks should be without subtasks, tags and assignees
                subtasks: await this.extendTasksWithTagsAndAssignees(subtasks.get(t.id) ?? [], true),
            }))
        );
    }

    async addTaskNew(data: TaskArgAdd): Promise<TaskAddResult> {
        // The caller is authorized on data.goalId only; a DB trigger would otherwise move the task into the list's project
        const foreign = await this.repository.referencesOutsideGoal({
            taskId: null,
            goalId: data.goalId,
            goalListId: data.goalListId,
            statusId: data.statusId,
            parentId: data.parentId,
        });
        if (foreign) return { ok: false, reason: 'foreign_reference' };

        const task = await this.repository.addTaskNew({
            data,
            creatorId: this.user.getUserData()?.id as number,
        });
        const result = await this.extendTasksWithTagsAndAssignees(task, true);

        if (task[0]) {
            eventBus.emit('task.created', {
                task: task[0],
                initiatorId: this.user.getUserData()?.id as number,
            });
        }

        return { ok: true, tasks: result };
    }

    async deleteTaskNew(data: TaskArgDelete) {
        const task = await this.repository.fetchTaskByIdNew(data.taskId);
        const result = await this.repository.deleteTaskNew(data);
        if (result) {
            eventBus.emit('task.deleted', { taskId: data.taskId, goalId: task?.goalId ?? 0, initiatorId: this.user.getUserData()?.id as number });
        }
        return result;
    }

    async toggleTaskUsers(data: TasksArgToggleTaskUsers) {
        const result = await this.repository.toggleTaskUsers(data);
        eventBus.emit('task.assigneesChanged', {
            taskId: data.taskId,
            userIds: data.userIds,
            initiatorId: this.user.getUserData()?.id as number,
        });
        return result;
    }

    async previewMoveToProject(args: TaskArgMove): Promise<TaskMovePreviewDto> {
        const planner = this.movePlanner();
        return planner.toPreview(await planner.plan(args));
    }

    async moveToProject(args: TaskArgMove): Promise<TaskMoveOutcome> {
        const decision = await this.movePlanner().plan(args);
        if (!decision.ok) return decision;
        const { plan } = decision;
        const initiatorId = this.user.getUserData()?.id as number;
        const repository = new TaskMoveRepository();
        const copier = new TaskNoteFileCopier({ filesRepository: new FilesRepository(), duplicator: new FileDuplicator(), quotas: this.fileQuotas() });
        const fileCopies = await copier.prepare({ plan, uploaderId: initiatorId, uploaderEmail: this.user.getUserData()?.email as string });

        try {
            if (plan.mode === 'copy') {
                const copy = await repository.executeCopy({ plan, creatorId: initiatorId, fileCopies });
                for (const task of copy.tasks) eventBus.emit('task.created', { task, initiatorId });
                if (fileCopies.items.length > 0) {
                    eventBus.emit('files.changed', { goalId: plan.targetGoalId, taskIds: copy.tasks.map((t) => t.id), initiatorId });
                }
                return { ok: true, data: { mode: 'copy', taskId: copy.rootTaskId, goalId: plan.targetGoalId } };
            }

            const task = await repository.executeMove({ plan, fileCopies });
            if (!task) return { ok: false, reason: 'not_found' };
            eventBus.emit('task.moved', { task, taskIds: plan.taskIds, fromGoalId: plan.sourceGoalId, toGoalId: plan.targetGoalId, initiatorId });
            for (const goalId of [plan.sourceGoalId, plan.targetGoalId]) eventBus.emit('files.changed', { goalId, taskIds: plan.taskIds, initiatorId });
            return { ok: true, data: { mode: 'move', taskId: task.id, goalId: plan.targetGoalId } };
        } finally {
            await copier.discardUnsaved(fileCopies).catch((err) => $logger.error(err, '[TasksManager] note file copies cleanup failed'));
        }
    }

    private fileQuotas(): FileQuotaResolver {
        const { mode, defaultOrganizationQuotaBytes } = FileStorageFactory.getInstance().quota;
        return new FileQuotaResolver({ repository: new FilesRepository(), mode, defaultOrganizationQuotaBytes });
    }

    private movePlanner(): TaskMovePlanner {
        const repository = new TaskMoveRepository();
        return new TaskMovePlanner({
            repository,
            noteFiles: new TaskNoteFilesPlanner({ repository, quotas: this.fileQuotas(), storages: FileStorageFactory.getInstance() }),
            userId: this.user.getUserData()?.id as number,
            checkerForGoal: (goalId) => this.user.permissionsFetcher.getCheckerForGoal(goalId),
        });
    }

    async fetchTasksForKanbanColumn(data: KanbanArgFetchTasksForColumn & { filters?: KanbanArgFilters }): Promise<{ tasks: TaskForClientNew[], nextCursor: string | number | null }> {
        const tasks = await this.repository.fetchTasksForKanbanColumn(data.goalId, data.columnId, data.cursor, data.filters);
        if (!tasks || tasks.length === 0) return { tasks: [], nextCursor: null };
        return { tasks: await this.extendTasksWithTagsAndAssignees(tasks), nextCursor: tasks[tasks.length - 1].kanbanOrder };
    }
}
