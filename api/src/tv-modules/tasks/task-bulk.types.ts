import { type } from 'arktype';
import type { TasksSchemaTypeForSelect } from 'taskview-db-schemas';
import type { TaskForClientNew } from './tasks.server.types';
import { TaskArkTypeDay } from './tasks.server.types';

export const TASK_BULK_MAX_TASKS = 100;

const taskId = type('0 < number.integer <= 2147483647');

const TaskBulkArkTypeDeadline = type({
    type: "'deadline'",
    endDate: TaskArkTypeDay.or('null'),
    'endTime?': type(/^\d{2}:\d{2}(:\d{2})?$/).or('null'),
});

const TaskBulkArkTypePriority = type({ type: "'priority'", priorityId: '1|2|3|null' });

const TaskBulkArkTypeStatus = type({ type: "'status'", statusId: taskId.or('null') });

const TaskBulkArkTypeList = type({ type: "'list'", goalListId: taskId.or('null') });

const TaskBulkArkTypeComplete = type({ type: "'complete'", complete: 'boolean' });

const TaskBulkArkTypeAssignees = type({
    type: "'assignees'",
    mode: "'add'|'remove'",
    userIds: taskId.array().atLeastLength(1).atMostLength(50),
});

const TaskBulkArkTypeDelete = type({ type: "'delete'" });

export const TaskBulkArkTypeOperation = TaskBulkArkTypeDeadline.or(TaskBulkArkTypePriority)
    .or(TaskBulkArkTypeStatus)
    .or(TaskBulkArkTypeList)
    .or(TaskBulkArkTypeComplete)
    .or(TaskBulkArkTypeAssignees)
    .or(TaskBulkArkTypeDelete);

export const TaskBulkArkType = type({
    taskIds: taskId.array().atLeastLength(1).atMostLength(TASK_BULK_MAX_TASKS),
    operation: TaskBulkArkTypeOperation,
});

export type TaskBulkArgs = typeof TaskBulkArkType.infer;

export type TaskBulkOperation = TaskBulkArgs['operation'];

export type TaskBulkAssigneesOperation = Extract<TaskBulkOperation, { type: 'assignees' }>;

export type TaskBulkDeadlineOperation = Extract<TaskBulkOperation, { type: 'deadline' }>;

export type TaskBulkStatusOperation = Extract<TaskBulkOperation, { type: 'status' }>;

export type TaskBulkFieldOperation = Exclude<TaskBulkOperation, { type: 'assignees' | 'delete' }>;

// forbidden also covers a task that does not exist: telling the two apart would reveal other people's task ids
export type TaskBulkSkipReason = 'forbidden' | 'not_found' | 'invalid' | 'failed';

export type TaskBulkSkipped = {
    taskId: number;
    reason: TaskBulkSkipReason;
};

export type TaskBulkResult = {
    updated: TaskForClientNew[];
    deleted: number[];
    skipped: TaskBulkSkipped[];
};

/** The task columns a bulk operation may write */
export type TaskBulkChanges = Partial<
    Pick<
        TasksSchemaTypeForSelect,
        'startDate' | 'startTime' | 'endDate' | 'endTime' | 'priorityId' | 'statusId' | 'kanbanOrder' | 'goalListId' | 'complete'
    >
>;

/** What the runner needs to know about a task before it writes */
export type TaskBulkRow = Pick<TasksSchemaTypeForSelect, 'id' | 'goalId' | 'startDate' | 'startTime' | 'statusId'>;

export type TaskBulkProjectArgs<T extends TaskBulkOperation = TaskBulkOperation> = {
    goalId: number;
    rows: TaskBulkRow[];
    operation: T;
};

/** Outcome for the tasks of one project; a task named nowhere here was not found any more */
export type TaskBulkProjectOutcome = {
    updated: TasksSchemaTypeForSelect[];
    deleted: number[];
    /** set when no task of the project was changed */
    rejected?: TaskBulkSkipReason;
    events: TaskBulkEvent[];
};

export type TaskBulkEvent = () => Promise<void>;

export type TaskBulkUpdateArgs = {
    taskIds: number[];
    changes: TaskBulkChanges;
};

export type TaskBulkStatusUpdateArgs = {
    goalId: number;
    taskIds: number[];
    statusId: number | null;
    /** the tasks that change column, in the order they should stand in it; the others keep their place */
    movingIds: number[];
};

export type TaskBulkStatusUpdateResult = {
    updated: TasksSchemaTypeForSelect[];
    /** new kanban order of the tasks that changed column */
    orders: Map<number, number>;
};

export type TaskBulkAssignee = {
    taskId: number;
    collabUserId: number;
};

export type TaskBulkRemoveAssigneesArgs = {
    taskIds: number[];
    userIds: number[];
};

export type TaskBulkDeadlineSplit = {
    /** tasks whose start would come after the new deadline: the start is dropped */
    withoutStart: number[];
    keepStart: number[];
};

export type TaskBulkMembersArgs = {
    goalId: number;
    userIds: number[];
};

export type TaskBulkReferenceArgs = {
    goalId: number;
    changes: TaskBulkChanges;
};

export type TaskBulkSplitArgs = {
    rows: TaskBulkRow[];
    endDate: string;
    endTime: string | null;
};

export type TaskBulkUpdatedArgs = {
    updated: TasksSchemaTypeForSelect[];
    /** the fields written to this task, as the task.updated event reports them */
    changesOf: (task: TasksSchemaTypeForSelect) => TaskBulkChanges;
};

export type TaskBulkAfterResponseArgs = {
    events: TaskBulkEvent[];
    /** ids of the tasks whose completion changed, for the integrations sync */
    completed: number[];
    operation: TaskBulkOperation;
};

export type TaskBulkOrderedRow = { id: number };

/** rows as the database returned them, to be put in the order the tasks were named in the request */
export type TaskBulkOrderArgs<Row extends TaskBulkOrderedRow> = {
    taskIds: number[];
    rows: Row[];
};
