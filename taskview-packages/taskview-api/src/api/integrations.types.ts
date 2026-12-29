export type IntegrationProvider = 'github' | 'gitlab' | 'gitea';

export type IntegrationAuthType = 'oauth' | 'github_app';

export type IntegrationCommentEvents = 'subscribed' | 'missing' | 'failed';

export type IntegrationRepoVisibility = 'public' | 'internal' | 'private';

export type IntegrationCommentSettings = {
    sendComments: boolean;
    composerDefaultOn: boolean;
};

export type IntegrationCommentSyncState = 'running' | 'done' | 'partial' | 'failed';

export type IntegrationCommentSyncReason =
    | 'rate_limited'
    | 'no_access'
    | 'provider_error'
    | 'too_many_comments'
    | 'budget_exceeded'
    | 'interrupted';

export type IntegrationCommentSync = {
    state: IntegrationCommentSyncState | null;
    startedAt: string | null;
    finishedAt: string | null;
    issuesDone: number;
    issuesTotal: number;
    imported: number;
    updated: number;
    deleted: number;
    reason: IntegrationCommentSyncReason | null;
};

export type IntegrationItem = {
    id: number;
    provider: IntegrationProvider;
    authType: IntegrationAuthType;
    repoFullName: string | null;
    repoExternalId: string | null;
    projectId: number;
    isActive: boolean;
    createdAt: string | null;
    updatedAt: string | null;
    commentEvents: IntegrationCommentEvents | null;
    commentSettings: IntegrationCommentSettings;
    repoVisibility: IntegrationRepoVisibility | null;
    commentSync: IntegrationCommentSync;
};

export type IntegrationArgAdd = {
    provider: IntegrationProvider;
    repoFullName: string;
    projectId: number;
};

export type IntegrationArgDelete = {
    id: number;
};

export type IntegrationArgToggle = {
    id: number;
    isActive: boolean;
};

export type IntegrationArgSelectRepo = {
    integrationId: number;
    repoFullName: string;
    repoExternalId: string;
};

export type IntegrationArgCommentSettings = {
    integrationId: number;
    sendComments?: boolean;
    composerDefaultOn?: boolean;
};

export type IntegrationSyncStatus = 'done' | 'failed' | 'in_progress';

export type IntegrationSyncReason = 'no_access' | 'provider_error';

export type IntegrationSyncComments = 'started' | 'already_running' | 'not_started';

export type RepoItem = {
    id: number;
    fullName: string;
    name: string;
    isPrivate: boolean;
    description: string | null;
    url: string;
};

export type IntegrationsConfig = {
    githubApp: {
        enabled: boolean;
        installUrl: string | null;
    };
};

export type IntegrationResponseConfig = IntegrationsConfig;
export type IntegrationResponseAdd = IntegrationItem | null;
export type IntegrationResponseFetch = IntegrationItem[];
export type IntegrationResponseToggle = IntegrationItem | null;
export type IntegrationResponseDelete = boolean;
export type IntegrationResponseSelectRepo = IntegrationItem | null;
export type IntegrationResponseRepos = RepoItem[];
export type IntegrationResponseSync = {
    synced: number;
    status: IntegrationSyncStatus;
    reason: IntegrationSyncReason | null;
    tasksCreated: number;
    comments: IntegrationSyncComments;
};
export type IntegrationResponseCommentSettings = IntegrationItem;
