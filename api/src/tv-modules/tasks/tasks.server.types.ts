import { type } from 'arktype';
import type { TaskItemInDb } from '../../types/tasks.types';
import type { TasksSchemaTypeForSelect } from 'taskview-db-schemas';
import type { Database } from '../../modules/db';
import { GoalPermissions } from '../../types/auth.types';
import type { GoalPermissionsChecker } from '../../core/GoalPermissionsChecker';

export const TaskArkTypeFetchTaskByIdNew = type({
    taskId: type('string|number').pipe((v) => Number(v)),
});

export const TaskArkTypeUpdate = type({
    id: 'number',
    // 'goalId?': 'number',
    'parentId?': 'number|null',
    'description?': 'string',
    'complete?': 'boolean',
    'goalListId?': 'number|null',
    // 'creatorId?': 'number',
    'note?': 'string',
    'priorityId?': '1|2|3|null',
    'startDate?': 'string|null',
    'endDate?': 'string|null',
    'startTime?': 'string|null',
    'endTime?': 'string|null',
    'statusId?': 'number|null',
    'taskOrder?': 'number',
    'kanbanOrder?': 'number',
    'amount?': 'string|null',
    'transactionType?': '1|0|null',
    'nodeGraphPosition?': 'object|null',
    'estimateValue?': 'number|null',
});

export const TaskArkTypeNumberFromString = type('string | number').pipe((v) => Number(v));

export const TaskArkTypeZeroOneToNumber = type("'0' | '1' | 0 | 1").pipe((v) => Number(v));

export const TaskArkTypePriorityToNumber = type("'1' | '2' | '3' | 1 | 2 | 3").pipe((v) => Number(v));

export const TaskArkTypeSelectedTagsToNumber = type('object | string').pipe((v) =>
    typeof v === 'string' ? JSON.parse(v) : v
);

export const TaskArkTypeFetchTasksNewFilters = type({
    'selectedUser?': TaskArkTypeNumberFromString,
    'priority?': TaskArkTypePriorityToNumber,
    'selectedTags?': TaskArkTypeSelectedTagsToNumber,
    'sprintId?': TaskArkTypeNumberFromString,
    // Any of these assignees; 0 stands for tasks without an assignee
    'assignees?': 'number.integer[]',
    // Any of these kanban statuses; 0 stands for tasks without a status
    'statuses?': 'number.integer[]',
    // Any of these priorities; 0 stands for tasks without a priority
    'priorities?': '(0 | 1 | 2 | 3)[]',
    // Any of these lists of the project; 0 stands for tasks outside every list
    'lists?': 'number.integer[]',
});

// A calendar day, as task dates are stored. The round trip rejects days that don't exist (2026-02-30),
// which Postgres would otherwise turn into a 500.
export const TaskArkTypeDay = type(/^\d{4}-\d{2}-\d{2}$/).narrow((value, ctx) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) || ctx.mustBe('a valid date');
});

export const TaskArkTypeFetchTasksNew = type({
    goalId: TaskArkTypeNumberFromString,
    componentId: TaskArkTypeNumberFromString,
    page: TaskArkTypeNumberFromString,
    showCompleted: TaskArkTypeZeroOneToNumber,
    firstNew: TaskArkTypeZeroOneToNumber,
    "sortBy?": "'date' | 'priority'",
    'searchText?': 'string',
    'filters?': type('object | string')
        .pipe((v) => {
            if (typeof v === 'string') {
                try {
                    return JSON.parse(v);
                } catch {
                    throw new Error('Invalid JSON for filters');
                }
            }
            return v;
        })
        .pipe(TaskArkTypeFetchTasksNewFilters),
    'unlimited?': type('string').pipe((v) => v === 'true'),
    'ignoreCompleted?': type('string').pipe((v) => v === 'true'),
    // Only tasks whose dates overlap this period (inclusive); tasks without dates are left out
    'dateFrom?': TaskArkTypeDay,
    'dateTo?': TaskArkTypeDay,
    // Only tasks with neither a start nor an end date
    'undated?': type('string').pipe((v) => v === 'true'),
    // Subtasks too, each with its parent, as the calendar shows them; only where the role may watch subtasks
    'includeSubtasks?': type('string').pipe((v) => v === 'true'),
    // Keyset paging: the tasks that come after this one in the requested order, instead of `page`.
    // Unlike an offset, it doesn't skip or repeat tasks when the ones already loaded change.
    'afterId?': TaskArkTypeNumberFromString,
    'afterPriority?': type("'1' | '2' | '3' | 'null'").pipe((v) => (v === 'null' ? null : (Number(v) as 1 | 2 | 3))),
});

export type TaskArgFetchTasksNew = typeof TaskArkTypeFetchTasksNew.infer;

export type TasksFetchArgs = {
    criteria: TaskArgFetchTasksNew;
    searchSubtasks: boolean;
    includeSubtasks: boolean;
};

export type TasksMatchingSubtaskIdsArgs = {
    taskIds: number[];
    searchText: string;
};

export type TaskArgUpdate = typeof TaskArkTypeUpdate.infer;

// A list, kanban column or parent from another project would silently move the task there (a DB trigger derives
// goal_id from the list), so updates must only reference the task's own project. Moving goes through /tasks/move.
export type TaskReferenceCheckArgs = {
    /** null when the task is being created: there is no task yet that a parent chain could loop back to */
    taskId: number | null;
    goalId: number;
    goalListId?: number | null;
    statusId?: number | null;
    parentId?: number | null;
};

export const TASK_UPDATABLE_COLUMNS = [
    'parentId',
    'description',
    'complete',
    'goalListId',
    'note',
    'priorityId',
    'startDate',
    'endDate',
    'startTime',
    'endTime',
    'statusId',
    'taskOrder',
    'kanbanOrder',
    'amount',
    'transactionType',
    'nodeGraphPosition',
    'estimateValue',
] as const satisfies ReadonlyArray<Exclude<keyof TaskArgUpdate, 'id'>>;

/**
 * We can add task only with these fields
 * Other fields like (tags, assignedUsers)
 * are managed by other modules
 */
export const TaskArkTypeAdd = type({
    goalId: 'number',
    parentId: type('number | null').optional(),
    description: 'string',
    complete: type('boolean | null').optional(),
    goalListId: type('string | number | null')
        .pipe((v) => (v === null ? null : Number(v)))
        .optional(),
    note: type('string | null').optional(),
    priorityId: type('1 | 2 | 3 | null').optional(),
    startDate: type('string | null').optional(),
    endDate: type('string | null').optional(),
    startTime: type('string | null').optional(),
    endTime: type('string | null').optional(),
    statusId: type('number | null').optional(),
    taskOrder: type('number | null').optional(),
    kanbanOrder: type('number | null').optional(),
    amount: type('number | null').optional(),
    transactionType: type('0 | 1 | null').optional(),
    nodeGraphPosition: type('object | null').optional(),
    estimateValue: type('number | null').optional(),
});

export type TaskArgAdd = typeof TaskArkTypeAdd.infer;

export const TASK_CREATABLE_COLUMNS = [
    'goalId',
    'parentId',
    'description',
    'complete',
    'goalListId',
    'note',
    'priorityId',
    'startDate',
    'endDate',
    'startTime',
    'endTime',
    'statusId',
    'taskOrder',
    'kanbanOrder',
    'amount',
    'transactionType',
    'nodeGraphPosition',
    'estimateValue',
] as const satisfies ReadonlyArray<keyof TaskArgAdd>;

export type TaskTransaction = Parameters<Parameters<Database['dbDrizzle']['transaction']>[0]>[0];

export type TaskTopPlaceArgs = {
    tx: TaskTransaction;
    goalId: number;
};

export type TaskUpdateAtTopArgs = {
    data: TaskArgUpdate;
    goalId: number;
};

export type TaskInsertArgs = {
    data: TaskArgAdd;
    creatorId: number;
};

export type TaskAddResult =
    | { ok: true; tasks: TaskForClientNew[] }
    | { ok: false; reason: 'foreign_reference' };

export const TASK_DEADLINE_FIELDS = ['startDate', 'endDate', 'startTime', 'endTime'] as const;

export const TaskFieldPermissionsForEditOrCreation = {
    description: GoalPermissions.TASKS_CAN_EDIT_DESCRIPTION,
    note: GoalPermissions.TASKS_CAN_EDIT_NOTE,
    goalListId: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    priorityId: GoalPermissions.TASKS_CAN_EDIT_PRIORITY,
    complete: GoalPermissions.TASKS_CAN_EDIT_STATUS,
    startDate: GoalPermissions.TASKS_CAN_EDIT_DEADLINE,
    endDate: GoalPermissions.TASKS_CAN_EDIT_DEADLINE,
    startTime: GoalPermissions.TASKS_CAN_EDIT_DEADLINE,
    endTime: GoalPermissions.TASKS_CAN_EDIT_DEADLINE,


    parentId: GoalPermissions.TASKS_CAN_ADD_SUBTASKS,
    statusId: GoalPermissions.KANBAN_CAN_MANAGE,
    taskOrder: GoalPermissions.TASKS_CAN_DELETE,
    kanbanOrder: GoalPermissions.KANBAN_CAN_MANAGE,
    amount: GoalPermissions.TASKS_CAN_DELETE,
    transactionType: GoalPermissions.TASKS_CAN_DELETE,
    nodeGraphPosition: GoalPermissions.TASKS_CAN_DELETE,
    estimateValue: GoalPermissions.TASKS_CAN_EDIT_PRIORITY,
};

// `complete` is not listed on purpose: whether a task is done is always visible to whoever gets the task.
// TASKS_CAN_EDIT_STATUS only decides who may change it (see the map above)
export const TaskFieldPermissionsForWatching = {
    description: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    note: GoalPermissions.TASK_CAN_WATCH_NOTE,

    goalListId: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    priorityId: GoalPermissions.TASKS_CAN_WATCH_PRIORITY,
    startDate: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    endDate: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    startTime: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    endTime: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,


    parentId: GoalPermissions.TASKS_CAN_WATCH_SUBTASKS,
    statusId: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    taskOrder: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    kanbanOrder: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    amount: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    transactionType: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
    nodeGraphPosition: GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
};

export type TaskWatchableField = keyof typeof TaskFieldPermissionsForWatching;

export type HideTaskFieldsArgs<T extends object> = {
    task: T;
    fields: TaskWatchableField[];
};

export type HideUnwatchableTaskFieldsArgs<T extends object> = {
    task: T;
    checker: GoalPermissionsChecker;
};

export type TaskForClientNew = TasksSchemaTypeForSelect & {
    tags: number[];
    assignedUsers: number[];
    historyId: number | null;
    subtasks: TaskForClientNew[];
    filesCount: number;
};

export type TaskParent = {
    id: number;
    description: string;
};

export type TaskWithParent = TaskForClientNew & {
    parent: TaskParent | null;
};

export const TaskArkTypeDelete = type({
    taskId: 'number',
});

export type TaskArgDelete = typeof TaskArkTypeDelete.infer;

export type TaskArgFetchTaskByIdNew = typeof TaskArkTypeFetchTaskByIdNew.infer;

export const TasksArkTypeToggleTaskUsers = type({
    taskId: 'number',
    userIds: 'number[]',
});

export type TasksArgToggleTaskUsers = typeof TasksArkTypeToggleTaskUsers.infer;

export const TaskArkTypeFetchTaskHistory = type({
    taskId: type('string|number').pipe((v) => Number(v)),
});

export type TaskArgFetchTaskHistory = typeof TaskArkTypeFetchTaskHistory.infer;

export const TaskArkTypeRestoreTaskHistory = type({
    historyId: type('string|number').pipe((v) => Number(v)),
    taskId: type('string|number').pipe((v) => Number(v)),
});

export type TaskArgRestoreTaskHistory = typeof TaskArkTypeRestoreTaskHistory.infer;

export type TaskUpdateResult =
    | { ok: true; task: TaskForClientNew; syncFailed?: boolean }
    | { ok: false; reason: 'not_found' | 'foreign_reference' };

// Columns that point into the task's project; a history snapshot from another project must not restore them
export const TASK_PROJECT_BOUND_COLUMNS = [
    'goal_list_id',
    'status_id',
    'sprint_id',
    'parent_id',
    'recurrence_rule_id',
    'recurrence_instance_date',
    'node_graph_position',
    'kanban_order',
] as const satisfies ReadonlyArray<keyof TaskItemInDb>;

export type TaskHistoryRestoreArgs = {
    snapshot: TaskItemInDb;
    currentGoalId: number;
};
