import { type } from 'arktype';
import type { Request } from 'express';
import { z } from 'zod';
import { StringToNumber } from '../../types/app.types';
import type { GoalPermissionType } from '../../types/auth.types';
import type { TaskTransaction } from '../tasks/tasks.server.types';

// ============ Arktype schemas ============

const NumberFromString = type('string|number').pipe((v) => Number(v));

export const KanbanArkTypeFetchAllStatuses = type({
    goalId: NumberFromString,
});

export const KanbanArkTypeStatusUpdate = type({
    id: NumberFromString,
    name: 'string',
    'viewOrder?': NumberFromString,
});

export const KanbanArkTypeDeleteStatus = type({
    id: NumberFromString,
});

export const KanbanArkTypeAddStatus = type({
    goalId: NumberFromString,
    name: 'string',
});

export type KanbanArgAddStatus = typeof KanbanArkTypeAddStatus.infer;

export type KanbanArgDeleteStatus = typeof KanbanArkTypeDeleteStatus.infer;

export type KanbanArgUpdateStatus = typeof KanbanArkTypeStatusUpdate.infer;

export type KanbanArgFetchAllStatuses = typeof KanbanArkTypeFetchAllStatuses.infer;

export const KanbanArkTypeReorderStatuses = type({
    goalId: NumberFromString,
    statusIds: 'number.integer[]',
});

export type KanbanArgReorderStatuses = typeof KanbanArkTypeReorderStatuses.infer;

export type KanbanReorderStatusesArgs = {
    goalId: number;
    /** every column of the goal, in the new order */
    statusIds: number[];
};

export type KanbanReorderStatusesResult =
    | { ok: true; statuses: KanbanStatusForClient[] }
    | { ok: false; reason: 'invalid_order' | 'save_failed' };

export type StatusBelongsToGoalArgs = { statusId: number; goalId: number };

export type KanbanDeleteStatusArgs = { id: number; goalId: number };

export type KanbanPlaceTaskArgs = {
    goalId: number;
    /** null: the backlog */
    columnId: number | null;
    taskId: number;
    /** the task right above the place of the drop, when there is one */
    prevTaskId: number | null;
    /** the task right below the place of the drop, when there is one */
    nextTaskId: number | null;
};

export type KanbanColumnPlace = { id: number; kanbanOrder: number };

export type KanbanColumnPlacesArgs = {
    tx: TaskTransaction;
    goalId: number;
    columnId: number | null;
};

export type KanbanSpreadColumnArgs = {
    tx: TaskTransaction;
    /** the tasks of the column from the top down; not empty */
    column: KanbanColumnPlace[];
};

export type KanbanOrderGap = { lower: number; upper: number };

export type KanbanStatusInDb = {
    id: number;
    goal_id: number;
    name: string;
    view_order: number;
};

export const KanbanArkTypeStatusToClient = type({
    id: 'number',
    goal_id: 'number',
    name: 'string',
    view_order: 'number',
}).pipe((item) => ({
    id: item.id,
    goalId: item.goal_id,
    name: item.name,
    viewOrder: item.view_order,
}));

export type KanbanStatusClient = typeof KanbanArkTypeStatusToClient.infer;

const NullableNumberFromString = type('string|number|null').pipe((v) => (v === 'null' || v === null || v === undefined) ? null : Number(v));

export const KanbanArkTypeFetchTasksForColumn = type({
    goalId: NumberFromString,
    columnId: NullableNumberFromString,
    cursor: NullableNumberFromString,
});

export type KanbanArgFetchTasksForColumn = typeof KanbanArkTypeFetchTasksForColumn.infer;

const NumberArrayFromCommaSeparatedString = type('string|undefined').pipe((v) => {
    if (!v) return [];
    return v.split(',').map(Number).filter((n) => !isNaN(n));
});

const SprintFilterFromString = type('string|number').pipe((v) => {
    const n = Number(v);
    return isNaN(n) ? undefined : n;
});

export const KanbanArkTypeFilters = type({
    'listIds?': NumberArrayFromCommaSeparatedString,
    'assigneeIds?': NumberArrayFromCommaSeparatedString,
    'sprintId?': SprintFilterFromString,
});

export type KanbanArgFilters = typeof KanbanArkTypeFilters.infer;

export const KanbanArkTypeGetTasksOrderForColumnAndCursor = type({
    goalId: NumberFromString,
    columnId: type('string|number|null').pipe((v) => (v === 'null' || v === null) ? null : Number(v)),
    cursor: type('string|number|null').pipe((v) => (v === 'null' || v === null) ? null : Number(v)),
});

export type KanbanArgGetTasksOrderForColumnAndCursor = typeof KanbanArkTypeGetTasksOrderForColumnAndCursor.infer;

export const KanbanArkTypeUpdateTasksOrder = type({
    goalId: NumberFromString,
    columnId: type('string|number|null').pipe((v) => (v === 'null' || v === null) ? null : Number(v)),
    taskId: NumberFromString,
    prevTaskId: type('string|number|null').pipe((v) => (v === 'null' || v === null) ? null : Number(v)),
    nextTaskId: type('string|number|null').pipe((v) => (v === 'null' || v === null) ? null : Number(v)),
});

export type KanbanArgUpdateTasksOrder = typeof KanbanArkTypeUpdateTasksOrder.infer;

export type KanbanGoalIdResolver = (req: Request) => Promise<number | null> | number | null;

export type RequireKanbanPermissionArgs = {
    /** the caller must hold at least ONE of these */
    anyOf: GoalPermissionType[];
    resolveGoalId: KanbanGoalIdResolver;
};

// ============ Deprecated Zod schemas ============

/** @deprecated */
export const KanbanSchemaFetchAllStatuses = z.object({
    goalId: StringToNumber,
});

/** @deprecated */
export const KanbanSchemaStatusUpdate = z.object({
    id: StringToNumber,
    name: z.string(),
    viewOrder: StringToNumber.optional(),
});

/** @deprecated */
export const KanbanSchemsDeleteStatus = z.object({
    id: StringToNumber,
});

/** @deprecated */
export const KanbanSchemaAddStatus = z.object({
    goalId: StringToNumber,
    name: z.string(),
});

/** @deprecated */
export type KanbanAddStatus = z.infer<typeof KanbanSchemaAddStatus>;

/** @deprecated */
export type DeleteKanbanStatus = z.infer<typeof KanbanSchemsDeleteStatus>;

/** @deprecated */
export type UpdateKanbanStatus = z.infer<typeof KanbanSchemaStatusUpdate>;

/** @deprecated */
export type FetchAllColumns = z.infer<typeof KanbanSchemaFetchAllStatuses>;

/** @deprecated */
export type KanbanStatusItemInDb = {
    id: number;
    goal_id: number;
    name: string;
    view_order: number;
};

/** @deprecated */
export const KanbanStatusToClientSchema = z
    .object({
        id: z.number(),
        goal_id: z.number(),
        name: z.string(),
        view_order: z.number(),
    })
    .transform((item) => ({
        id: item.id,
        goalId: item.goal_id,
        name: item.name,
        viewOrder: item.view_order,
    }));

/** @deprecated */
export type KanbanStatusForClient = z.infer<typeof KanbanStatusToClientSchema>;
