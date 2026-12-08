export type TaskBulkSpecTaskArgs = {
    jwt: string;
    goalId: number;
    startDate?: string;
    startTime?: string;
    endDate?: string;
    endTime?: string;
};

export type TaskBulkSpecDatesRow = {
    goal_id: number;
    description: string;
    priority_id: number | null;
    complete: boolean;
    goal_list_id: number | null;
    status_id: number | null;
    start_date: string | null;
    end_date: string | null;
    start_time: string | null;
    end_time: string;
};
