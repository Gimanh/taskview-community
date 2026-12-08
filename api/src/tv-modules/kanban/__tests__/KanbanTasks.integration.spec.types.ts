export type KanbanSpecAuth = { headers: { Authorization: string } };

export type KanbanSpecAccount = {
    email: string;
    auth: KanbanSpecAuth;
};

export type KanbanSpecBoard = {
    goalId: number;
    /** the three columns every new project gets, left to right */
    columns: number[];
};

export type KanbanSpecColumnArgs = {
    goalId: number;
    /** null: the backlog, the tasks that are in no column */
    columnId: number | null;
    auth?: KanbanSpecAuth;
};

export type KanbanSpecTasksArgs = KanbanSpecColumnArgs & {
    count: number;
};

export type KanbanSpecDropArgs = KanbanSpecColumnArgs & {
    taskId: number;
    /** the task right above the place of the drop */
    after?: number | null;
    /** the task right below the place of the drop */
    before?: number | null;
};

export type KanbanSpecPlace = {
    id: number;
    statusId: number | null;
    kanbanOrder: number | null;
};
