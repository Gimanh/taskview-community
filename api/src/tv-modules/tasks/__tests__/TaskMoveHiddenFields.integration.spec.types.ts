export type TaskMoveHiddenSpecAuth = { headers: { Authorization: string } };

export type TaskMoveHiddenSpecSecretTask = {
    root: number;
    subtask: number;
};

export type TaskMoveHiddenSpecMoveArgs = {
    taskId: number;
    auth: TaskMoveHiddenSpecAuth;
};
