import type { TaskBulkOperation } from '../task-bulk.types';

export type TaskBulkBatchingSpecAuth = { headers: { Authorization: string } };

export type TaskBulkBatchingSpecTaskArgs = {
    goalId: number;
    parentId?: number;
    statusId?: number;
    description?: string;
};

export type TaskBulkBatchingSpecRunArgs = {
    taskIds: number[];
    operation: TaskBulkOperation;
};

export type TaskBulkBatchingSpecCountArgs = {
    size: number;
    operation: () => TaskBulkOperation;
};

export type TaskBulkBatchingSpecOperationCase = {
    name: string;
    operation: () => TaskBulkOperation;
};

export type TaskBulkBatchingSpecCalls = {
    setBased: number;
    perTask: number;
};
