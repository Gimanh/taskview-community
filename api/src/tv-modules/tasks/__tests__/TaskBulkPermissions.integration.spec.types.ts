import type { TaskBulkOperation } from '../task-bulk.types';

export type TaskBulkPermissionsSpecAuth = { headers: { Authorization: string } };

export type TaskBulkPermissionsSpecState = {
    exists: boolean;
    endDate: string | null;
    priorityId: number | null;
    complete: boolean | null;
    statusId: number | null;
    goalListId: number | null;
    assignees: number[];
};

export type TaskBulkPermissionsSpecCase = {
    name: string;
    permission: string;
    operation: () => TaskBulkOperation;
    /** another operation that needs a different permission and must keep working while this one is revoked */
    control: () => TaskBulkOperation;
    applied: (state: TaskBulkPermissionsSpecState) => boolean;
    controlApplied: (state: TaskBulkPermissionsSpecState) => boolean;
};

export type TaskBulkPermissionsSpecRunArgs = {
    taskId: number;
    operation: TaskBulkOperation;
};

export type TaskBulkPermissionsSpecToggleArgs = {
    permission: string;
    enabled: boolean;
};
