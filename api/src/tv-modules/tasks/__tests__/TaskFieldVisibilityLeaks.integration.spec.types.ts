export type TaskFieldVisibilitySpecAuth = { headers: { Authorization: string } };

export type TaskFieldVisibilitySpecTask = {
    id: number;
    description: string | null;
    note: string | null;
    priorityId: number | null;
    amount: string | null;
};

export type TaskFieldVisibilitySpecPlanningArgs = {
    auth: TaskFieldVisibilitySpecAuth;
    scope: 'backlog' | 'sprint';
};
