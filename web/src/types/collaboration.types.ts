import type { CollaborationResponseFetchAllUsers } from 'taskview-api'

export type CollaborationUsers = CollaborationResponseFetchAllUsers[];

export type CollaborationInviteWithRolesArgs = {
    goalId: number;
    email: string;
    roles: number[];
};

export type CollaborationInviteWithRolesResult = 'invited' | 'rolesFailed' | 'failed';

export type CollaborationStore = {
    users: CollaborationUsers;
    allUsers: CollaborationUsers;
};
