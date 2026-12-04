import type { TaskBulkOperation } from '../task-bulk.types';

export type TaskBulkLoadSpecAuth = { headers: { Authorization: string } };

export type TaskBulkLoadSpecStage = {
    name: string;
    operation: () => TaskBulkOperation;
    /** the event every changed task must produce */
    event: 'task.updated' | 'task.assigneesChanged' | 'task.deleted';
    /** how many of the tasks are in the expected state afterwards */
    countDone: () => Promise<number>;
    /** extra numbers of the stage for the report */
    inspect?: () => Promise<Partial<TaskBulkLoadSpecReport>>;
};

export type TaskBulkLoadSpecReport = {
    stage: string;
    requests: number;
    respondedInMs: number;
    slowestRequestMs: number;
    eventsHandledInMs: number;
    poolPeakConnections: number;
    poolPeakWaiting: number;
    probeRequests: number;
    probeSlowestMs: number;
    loggedErrors: number;
    /** kanban column stage: how many different places the moved tasks got */
    distinctKanbanPlaces?: number;
};

export type TaskBulkLoadSpecPoolStats = {
    totalCount: number;
    waitingCount: number;
};
