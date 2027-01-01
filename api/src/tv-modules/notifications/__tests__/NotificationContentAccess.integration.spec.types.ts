export type NotificationAccessSpecAuth = { headers: { Authorization: string } };

export type NotificationAccessSpecMember = {
    id: number;
    email: string;
    collabId: number;
    auth: NotificationAccessSpecAuth;
};

export type NotificationAccessSpecNotice = {
    type: string;
    taskId: number | null;
    title: string;
    body: string;
};

export type NotificationAccessSpecNoticesArgs = {
    member: NotificationAccessSpecMember;
    taskId: number;
    /** types that must all be there before the list counts as complete */
    expected: string[];
};
