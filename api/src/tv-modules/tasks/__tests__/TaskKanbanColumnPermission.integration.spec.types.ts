export type TaskKanbanColumnSpecAuth = { headers: { Authorization: string } };

export type TaskKanbanColumnSpecMoveArgs = {
    auth: TaskKanbanColumnSpecAuth;
    taskId: number;
    statusId: number;
};
