import type { TaskBulkOperation } from '../task-bulk.types';

export type TaskBulkSecuritySpecAuth = { headers: { Authorization: string } };

export type TaskBulkSecuritySpecTaskArgs = {
    auth: TaskBulkSecuritySpecAuth;
    goalId: number;
    description?: string;
    note?: string;
};

export type TaskBulkSecuritySpecRunArgs = {
    auth: TaskBulkSecuritySpecAuth;
    taskIds: unknown;
    operation: unknown;
};

export type TaskBulkSecuritySpecState = {
    exists: boolean;
    goalId: number | null;
    description: string | null;
    endDate: string | null;
    priorityId: number | null;
    complete: boolean | null;
    statusId: number | null;
    goalListId: number | null;
    assignees: number[];
};

export type TaskBulkSecuritySpecTokenArgs = {
    allowedPermissions?: string[];
    allowedGoalIds?: number[];
};

export type TaskBulkSecuritySpecOperationCase = {
    name: string;
    operation: () => TaskBulkOperation;
};
