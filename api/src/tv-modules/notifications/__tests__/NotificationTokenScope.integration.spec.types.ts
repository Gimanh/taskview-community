export type NotificationTokenSpecAuth = { headers: { Authorization: string } };

export type NotificationTokenSpecNotice = {
    id: number;
    type: string;
    taskId: number | null;
    title: string;
    read: boolean;
};

export type NotificationTokenSpecJoinArgs = {
    goalId: number;
    permissions: string[];
};

export type NotificationTokenSpecTokenArgs = {
    allowedGoalIds: number[];
    allowedPermissions: string[];
};

export type NotificationTokenSpecAssignArgs = {
    goalId: number;
    collabId: number;
    title: string;
};
