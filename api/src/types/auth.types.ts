import type { Request, Response } from 'express';
import { z } from 'zod';
import type { GoalPermissionsFetcher } from '../core/GoalPermissionsFetcher';

export type UserDbRecord = {
    id: number;
    login: string;
    email: string;
    password: string;
    block: 1 | 0;
    confirm_email_code: string | null;
    remind_password_code: string | null;
    remind_password_time: number | null;
    remember_token: string | null;
    login_code_attempts: number;
};

export const UserJwtPayloadSchema = z.object({
    id: z.number(),
    userData: z.object({
        id: z.number(),
        login: z.string(),
        email: z.string(),
    }),
});

export type AuthTokenType = 'access' | 'refresh';

// A signed session token as it comes in: the session payload plus the token type
export const AuthTokenPayloadSchema = UserJwtPayloadSchema.extend({
    typ: z.enum(['access', 'refresh']),
    jti: z.string().optional(),
});

export type AuthTokenPayload = z.infer<typeof AuthTokenPayloadSchema>;

export type ValidateTokenArgs = {
    token: string;
    type: AuthTokenType;
};

export const RegisterUserInDbSchema = z.object({
    login: z.string(),
    email: z.string().email(),
    password: z.string(),
    confirmEmailCode: z.string(),
    block: z.number().min(0).max(1),
});

export type UserJwtPayload = z.infer<typeof UserJwtPayloadSchema>; //{ id: number; userData: Pick<UserDbRecord, 'id' | 'login' | 'email'> };

// A verified refresh token: the session payload plus the id the session expects to see next
export type RefreshTokenPayload = UserJwtPayload & { jti: string };

export type IssueTokensArgs = {
    payload: UserJwtPayload;
    refreshJti: string;
};

export type OpenSessionArgs = {
    req: Request;
    res: Response;
    userData: UserDbRecord;
};

export type CreateUserSessionArgs = {
    req: Request;
    userData: UserDbRecord;
};

export type OpenedSession = {
    sessionId: number;
    refreshJti: string;
    csrfToken: string;
};

export type SendSessionArgs = {
    res: Response;
    userData: UserDbRecord;
    session: OpenedSession;
};

export type CreateSessionArgs = {
    userId: number;
    ip: string | undefined;
    userAgent: string | undefined;
    refreshJti: string;
    csrfToken: string;
};

export type VerifyCsrfTokenArgs = {
    sessionId: number;
    csrfToken: string | undefined;
};

export type CsrfTokenCheck = 'valid' | 'invalid' | 'inactive';

export type RotateRefreshTokenArgs = {
    sessionId: number;
    presentedJti: string;
    nextJti: string;
};

/**
 * rotated  - the current token was presented and is replaced by nextJti
 * repeated - the token replaced a moment ago was presented again (parallel tabs, a retry): refreshJti is the current one
 * reused   - an older token of the session was presented: it has leaked
 * inactive - the session does not exist or has expired
 */
export type RefreshRotationResult =
    | { status: 'rotated'; refreshJti: string }
    | { status: 'repeated'; refreshJti: string }
    | { status: 'reused' }
    | { status: 'inactive' };

export type RegisterUserInDb = z.infer<typeof RegisterUserInDbSchema>;


export const ConfirmEmailReqDataSchema = z.object({
    login: z.string(),
    code: z.string(),
});

export type ConfirmEmailReqData = z.infer<typeof ConfirmEmailReqDataSchema>;

export type ConfirmPasswordlessSignInArgs = {
    userId: number;
    passwordHash: string;
};

// A login ends up in the links of confirmation and password reset emails
const LOGIN_PATTERN = /^[a-zA-Z0-9._-]+$/;

export const RegistrationSchema = z.object({
    email: z.string().max(255),
    password: z.string().min(6).max(128),
    passwordRepeat: z.string().max(128),
    login: z.string().min(3).max(50).regex(LOGIN_PATTERN).toLowerCase().optional(),
});

export type Registration = z.infer<typeof RegistrationSchema>;

export const RemindPasswordSchema = z.object({
    email: z.string(),
});

export type RemindPassword = z.infer<typeof RemindPasswordSchema>;

export const ChangePasswordDataScheme = z
    .object({
        login: z.string(),
        code: z.string().min(1).max(64),
        password: z.string().min(6).max(128),
        passwordRepeat: z.string().max(128),
    })
    .refine((data) => data.password === data.passwordRepeat, {
        message: "Passwords don't match",
        path: ['passwordRepeat'],
    });

export type ChangePasswordData = z.infer<typeof ChangePasswordDataScheme>;

export const ChangeOwnPasswordSchema = z
    .object({
        code: z.string().min(1).max(64),
        password: z.string().min(6).max(128),
        passwordRepeat: z.string().max(128),
    })
    .refine((data) => data.password === data.passwordRepeat, {
        message: "Passwords don't match",
        path: ['passwordRepeat'],
    });

export type ChangeOwnPassword = z.infer<typeof ChangeOwnPasswordSchema>;

export const ChangeOwnPasswordByPasswordSchema = z
    .object({
        currentPassword: z.string().min(1).max(128),
        password: z.string().min(6).max(128),
        passwordRepeat: z.string().max(128),
    })
    .refine((data) => data.password === data.passwordRepeat, {
        message: "Passwords don't match",
        path: ['passwordRepeat'],
    });

export type ChangeOwnPasswordByPassword = z.infer<typeof ChangeOwnPasswordByPasswordSchema>;

export type PasswordChangeConfirmationMode = 'email' | 'password';

export type LoginMethod = 'magic-link' | 'password' | 'sso' | 'social';

export const ChangeDefaultUserCredentialsSchema = z
    .object({
        currentPassword: z.string().min(1).max(128),
        login: z.string().min(3).max(64).regex(LOGIN_PATTERN).toLowerCase(),
        email: z.string().email().max(255).toLowerCase(),
        password: z.string().min(6).max(128),
        passwordRepeat: z.string().max(128),
    })
    .refine((data) => data.password === data.passwordRepeat, {
        message: "Passwords don't match",
        path: ['passwordRepeat'],
    });

export type ChangeDefaultUserCredentials = z.infer<typeof ChangeDefaultUserCredentialsSchema>;

export type UpdateUserCredentialsArgs = {
    userId: number;
    oldEmail: string;
    login: string;
    email: string;
    passwordHash: string;
};

export type UpdateUserEmailArgs = {
    userId: number;
    oldEmail: string;
    email: string;
};

export type UpdateUserCredentialsResult = 'ok' | 'conflict' | 'error';

export type LoginCodeAttempt = {
    rememberToken: string;
    attempts: number;
};

export type ConsumeLoginCodeArgs = {
    userId: number;
    rememberToken: string;
};

export type ReserveLoginCodeSendArgs = {
    userId: number;
    hourlyLimit: number;
};

export type LoginCodeSendReservation = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export type ConsumeReminderCodeArgs = {
    userId: number;
    code: string;
    /** unix seconds; a code issued before this moment has expired */
    issuedAfter: number;
};

export const DeleteAccountSchema = z.object({
    code: z.string().min(1).max(64),
});

export type AddDeleteAccountCodeArgs = {
    userId: number;
    code: string;
};

export type DeleteAccountByCodeArgs = {
    userId: number;
    code: string;
    /** seconds; a code issued longer ago than this has expired */
    ttlSeconds: number;
};

export const RefreshTokenSchema = z.object({
    refreshToken: z.string(),
});

export type RefreshToken = z.infer<typeof RefreshTokenSchema>;

export type GoalPermissionType = (typeof GoalPermissions)[keyof typeof GoalPermissions];
export type GoalPermissionsForClient = { [key in GoalPermissionType]?: true };
type PemrissionId = number;

// export type GoalPermissionItemsFromDb = Record<GoalPermissionType, PemrissionId>[];
export type GoalPermissionItemsFromDb = { permissionName: GoalPermissionType; permissionId: PemrissionId }[];

export const GoalPermissions = {
    ACCESS_CREATE_GOALS: 'access_create_goals',
    ACCESS_EDIT_GOALS: 'access_edit_goals',
    ACCESS_DELETE_GOALS: 'access_delete_goals',
    ACCESS_CREATE_COMPONENTS: 'access_create_components',
    ACCESS_EDIT_COMPONENTS: 'access_edit_components',
    ACCESS_DELETE_COMPONENTS: 'access_delete_components',
    ACCESS_CREATE_TASKS: 'access_create_tasks',
    ACCESS_EDIT_TASKS: 'access_edit_tasks',
    ACCESS_DELETE_TASKS: 'access_delete_tasks',

    GOAL_CAN_DELETE: 'goal_can_delete',
    GOAL_CAN_EDIT: 'goal_can_edit',
    GOAL_CAN_MANAGE_USERS: 'goal_can_manage_users',
    GOAL_CAN_WATCH_CONTENT: 'goal_can_watch_content',
    GOAL_CAN_ADD_TASK_LIST: 'goal_can_add_task_list',

    KANBAN_CAN_MANAGE: 'kanban_can_manage',
    KANBAN_CAN_VIEW: 'kanban_can_view',

    GRAPH_CAN_MANAGE: 'graph_can_manage',
    GRAPH_CAN_VIEW: 'graph_can_view',

    COMPONENT_CAN_DELETE: 'component_can_delete',
    COMPONENT_CAN_EDIT: 'component_can_edit',
    COMPONENT_CAN_WATCH_CONTENT: 'component_can_watch_content',
    COMPONENT_CAN_ADD_TASKS: 'component_can_add_tasks',

    COMPONENT_CAN_EDIT_ALL_TASKS: 'component_can_edit_all_tasks',
    COMPONENT_CAN_EDIT_THEIR_TASKS: 'component_can_edit_their_tasks',

    TASKS_CAN_DELETE: 'task_can_delete',
    TASKS_CAN_EDIT_DESCRIPTION: 'task_can_edit_description',
    TASKS_CAN_EDIT_STATUS: 'task_can_edit_status',
    TASKS_CAN_EDIT_NOTE: 'task_can_edit_note',
    TASK_CAN_WATCH_NOTE: 'task_can_watch_note',
    TASKS_CAN_EDIT_DEADLINE: 'task_can_edit_deadline',
    TASKS_CAN_WATCH_DETAILS: 'task_can_watch_details',
    TASKS_CAN_WATCH_SUBTASKS: 'task_can_watch_subtasks',
    TASKS_CAN_ADD_SUBTASKS: 'task_can_add_subtasks',
    TASKS_CAN_EDIT_TAGS: 'task_can_edit_tags',
    TASKS_CAN_WATCH_TAGS: 'task_can_watch_tags',
    TASKS_CAN_WATCH_PRIORITY: 'task_can_watch_priority',
    TASKS_CAN_EDIT_PRIORITY: 'task_can_edit_priority',
    TASKS_CAN_ACCESS_HISTORY: 'task_can_access_history',
    TASKS_CAN_RECOVERY_HISTORY: 'task_can_recovery_history',
    TASKS_CAN_ASSIGN_USERS: 'task_can_assign_users',
    TASKS_CAN_WATCH_ASSIGNED_USERS: 'task_can_watch_assigned_users',

    INTEGRATIONS_CAN_MANAGE: 'integrations_can_manage',
    INTEGRATIONS_CAN_VIEW: 'integrations_can_view',

    ANALYTICS_CAN_VIEW: 'analytics_can_view',

    TIMETRACKING_CAN_VIEW: 'timetracking_can_view',
    TIMETRACKING_CAN_LOG: 'timetracking_can_log',
    TIMETRACKING_CAN_MANAGE_ALL: 'timetracking_can_manage_all',

    ORG_CAN_VIEW: 'org_can_view',
    ORG_CAN_MANAGE: 'org_can_manage',
    ORG_CAN_MANAGE_MEMBERS: 'org_can_manage_members',
    SSO_CAN_MANAGE: 'sso_can_manage',
    WEBHOOKS_CAN_MANAGE: 'webhooks_can_manage',
    WEBHOOKS_CAN_VIEW: 'webhooks_can_view',
    BILLING_CAN_MANAGE: 'billing_can_manage',

    SPRINT_CAN_VIEW: 'sprint_can_view',
    SPRINT_CAN_MANAGE: 'sprint_can_manage',
    SPRINT_CAN_ASSIGN_TASKS: 'sprint_can_assign_tasks',
    SPRINT_CAN_VIEW_ANALYTICS: 'sprint_can_view_analytics',

    FILE_CAN_VIEW: 'file_can_view',
    FILE_CAN_MANAGE: 'file_can_manage',

    AUTOMATION_CAN_VIEW: 'automation_can_view',
    AUTOMATION_CAN_MANAGE: 'automation_can_manage',

    COMMENT_CAN_VIEW: 'comment_can_view',
    COMMENT_CAN_ADD: 'comment_can_add',
    COMMENT_CAN_MANAGE: 'comment_can_manage',
    COMMENT_CAN_POST_EXTERNAL: 'comment_can_post_external',
} as const;

export type PermissionsEntityType =
    | typeof GoalPermissionsFetcher.PERMISSION_TYPE_FOR_GOAL
    | typeof GoalPermissionsFetcher.PERMISSION_TYPE_FOR_TASKLIST
    | typeof GoalPermissionsFetcher.PERMISSION_TYPE_FOR_TASK;

export type FetchGoalIdsWithAnyPermissionParams = {
    userId: number;
    email: string;
    organizationId: number;
    permissionNames: string[];
};

export type FetchPermissionsForGoalByUserParams = {
    goalId: number;
    userId: number;
    email: string;
};

export type FetchPermissionsForGoalsParams = {
    goalIds: number[];
    userId: number;
    email: string;
};

export type GoalPermissionItemsWithGoalFromDb = (GoalPermissionItemsFromDb[number] & { goalId: number })[];

export type LoginAttemptArgs = {
    login: string;
    ip: string | undefined;
};

export type LoginAttemptSubject = {
    key: string;
    limit: number;
};

export type LoginHandoffState = {
    platform: string;
    challenge: string | null;
};

export type HandoffLoginCodeArgs = {
    // "code:issuedAt" as generated for any login code
    code: string;
    challenge: string;
};

export type ParsedLoginCode = {
    code: string;
    issuedAt: number | null;
    challenge: string | null;
};

export type VerifierMatchArgs = {
    challenge: string;
    verifier: unknown;
};
