import { type } from 'arktype';
import type { Request } from 'express';
import type { AppUser } from '../../core/AppUser';
import type {
    CommentProvider,
    CommentsSchemaTypeForSelect,
    IntegrationCommentEventsDb,
    IntegrationCommentSyncReasonDb,
    IntegrationCommentSyncResultDb,
    IntegrationCommentSyncStateDb,
    IntegrationRepoVisibilityDb,
    IntegrationsSchemaTypeForSelect,
    IntegrationTaskMapSchemaTypeForSelect,
} from 'taskview-db-schemas';

export const IntegrationsArkTypeAdd = type({
    provider: "'github' | 'gitlab' | 'gitea'",
    repoFullName: 'string',
    projectId: 'number',
});
export type IntegrationsArgAdd = typeof IntegrationsArkTypeAdd.infer;

export const IntegrationsArkTypeDelete = type({
    id: 'number',
});
export type IntegrationsArgDelete = typeof IntegrationsArkTypeDelete.infer;

export const IntegrationsArkTypeToggle = type({
    id: 'number',
    isActive: 'boolean',
});
export type IntegrationsArgToggle = typeof IntegrationsArkTypeToggle.infer;

export const IntegrationsArkTypeFetch = type({
    projectId: 'string',
});
export type IntegrationsArgFetch = typeof IntegrationsArkTypeFetch.infer;

export const IntegrationsArkTypeSelectRepo = type({
    integrationId: 'number',
    repoFullName: 'string',
    repoExternalId: 'string',
});
export type IntegrationsArgSelectRepo = typeof IntegrationsArkTypeSelectRepo.infer;

export const IntegrationProviderArkType = type("'github' | 'gitlab' | 'gitea'");
export type IntegrationProvider = typeof IntegrationProviderArkType.infer;

export const IntegrationAuthTypeArkType = type("'oauth' | 'github_app'");
export type IntegrationAuthType = typeof IntegrationAuthTypeArkType.infer;

export const INTEGRATIONS_OAUTH_NONCE_COOKIE = 'tv_integrations_oauth';
export const INTEGRATIONS_OAUTH_NONCE_PATH = '/module/integrations/oauth';
export const INTEGRATIONS_OAUTH_STATE_TTL_SECONDS = 600;

export type OAuthStatePayload = {
    userId: number;
    projectId: number;
    provider: IntegrationProvider;
    nonceHash: string;
    authType?: IntegrationAuthType;
    switchIntegrationId?: number;
};

export type GetOAuthUrlArgs = {
    provider: IntegrationProvider;
    projectId: number;
    userId: number;
    nonce: string;
    authType: IntegrationAuthType;
    switchIntegrationId?: number;
};

export type VerifyOAuthStateArgs = {
    provider: IntegrationProvider;
    state: string;
    nonce: string | undefined;
};

export type CompleteOAuthCallbackArgs = {
    provider: IntegrationProvider;
    code: string;
    payload: OAuthStatePayload;
};

export type GiteaFetchIssuesArgs = {
    accessToken: string;
    repoFullName: string;
    since?: string;
};

export type GiteaCreateWebhookArgs = {
    accessToken: string;
    repoFullName: string;
    webhookUrl: string;
    secret: string;
};

export type GiteaVerifyWebhookSignatureArgs = {
    rawBody: Buffer;
    signature: string;
    secret: string;
};

export type GiteaUpdateIssueStateArgs = {
    accessToken: string;
    repoFullName: string;
    issueNumber: number;
    state: 'open' | 'closed';
};

export type RepoItemForClient = {
    id: number;
    fullName: string;
    name: string;
    isPrivate: boolean;
    description: string | null;
    url: string;
};

export type CanManageIntegrationsArgs = {
    user: AppUser;
    projectId: number;
};

export type AppUserFromIdArgs = {
    req: Request;
    userId: number;
};

export type IntegrationAccessSource = 'project' | 'integration';

export type IntegrationAccessTarget = {
    source: IntegrationAccessSource;
    location: 'body' | 'query';
    field: 'projectId' | 'id' | 'integrationId';
};

export type ResolveIntegrationProjectArgs = {
    req: Request;
    target: IntegrationAccessTarget;
};

export type IntegrationPublicRow = Pick<
    IntegrationsSchemaTypeForSelect,
    | 'id'
    | 'provider'
    | 'authType'
    | 'repoFullName'
    | 'repoExternalId'
    | 'projectId'
    | 'isActive'
    | 'createdAt'
    | 'updatedAt'
    | 'commentEvents'
    | 'commentsOutboundEnabled'
    | 'commentsOutboundDefaultOn'
    | 'repoVisibility'
    | 'commentsSyncState'
    | 'commentsSyncStartedAt'
    | 'commentsSyncHeartbeatAt'
    | 'commentsSyncFinishedAt'
    | 'commentsSyncResult'
>;

export type IntegrationCommentSyncPublic = {
    state: IntegrationCommentSyncStateDb | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    issuesDone: number;
    issuesTotal: number;
    imported: number;
    updated: number;
    deleted: number;
    reason: IntegrationCommentSyncReasonDb | null;
};

export type IntegrationPublic = Pick<
    IntegrationsSchemaTypeForSelect,
    'id' | 'provider' | 'authType' | 'repoFullName' | 'repoExternalId' | 'projectId' | 'isActive' | 'createdAt' | 'updatedAt'
> & {
    commentEvents: IntegrationCommentEventsDb | null;
    commentSettings: { sendComments: boolean; composerDefaultOn: boolean };
    repoVisibility: IntegrationRepoVisibilityDb | null;
    commentSync: IntegrationCommentSyncPublic;
};

export type IntegrationsTasksCompleteArgs = {
    taskIds: number[];
    complete: boolean;
};

export type IntegrationsCreateWithTokenArgs = {
    provider: IntegrationProvider;
    authType: IntegrationAuthType;
    projectId: number;
    accessTokenEncrypted: string;
    refreshTokenEncrypted: string | null;
};

export type GitHubAppConfig = {
    clientId: string;
    clientSecret: string;
    slug: string;
    privateKey: string;
    webhookSecret: string;
    callbackUrl: string;
};

export type GitHubAppInstallationTokenArgs = {
    installationId: string;
    repositoryId: string;
};

export type GitHubAppCachedToken = {
    token: string;
    expiresAt: number;
};

export type GitHubAppUserRepo = {
    id: number;
    full_name: string;
    name: string;
    private: boolean;
    description: string | null;
    html_url: string;
    installationId: string;
    canManageIssues: boolean;
};

export type GitHubAppRepoPermissions = {
    admin?: boolean;
    maintain?: boolean;
    push?: boolean;
    triage?: boolean;
    pull?: boolean;
};

export type GitHubAppRepoResponse = Omit<GitHubAppUserRepo, 'installationId' | 'canManageIssues'> & {
    permissions?: GitHubAppRepoPermissions;
};

export type GitHubAppFetchInstallationReposArgs = {
    userAccessToken: string;
    installationId: string;
};

export type IntegrationsConnectGitHubAppRepoArgs = {
    integrationId: number;
    repoFullName: string;
    repoExternalId: string;
    installationId: string;
    repoVisibility: IntegrationRepoVisibilityDb;
};

export type IntegrationsUpdateRepoArgs = {
    integrationId: number;
    repoFullName: string;
    repoExternalId: string;
    repoVisibility: IntegrationRepoVisibilityDb;
};

export type IntegrationsSelectGitHubAppRepoArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    repoExternalId: string;
};

export type GitHubAppInstallationReposArgs = {
    installationId: string;
    repoExternalIds: string[];
};

export type GitHubAppInstallationRepoArgs = {
    installationId: string;
    repoExternalId: string;
};

export type IntegrationIssueAction = 'opened' | 'edited' | 'closed' | 'reopened';

export type IntegrationIssueEventArgs = {
    integrations: IntegrationsSchemaTypeForSelect[];
    action: IntegrationIssueAction | null;
    sourceUrl: string;
    issue: {
        number: number;
        title: string;
        body: string | null;
    };
};

export type IntegrationsConfig = {
    githubApp: {
        enabled: boolean;
        installUrl: string | null;
    };
};

export type IntegrationTasksSyncedArgs = {
    goalId: number;
    taskIds: number[];
    kind: 'created' | 'updated';
};

export type IntegrationsSwitchResult = 'switched' | 'app_not_installed' | 'not_switchable';

export type IntegrationsSwitchTargetArgs = {
    integrationId: number;
    projectId: number;
};

export type IntegrationsSwitchCallbackArgs = {
    code: string;
    payload: OAuthStatePayload;
};

export type IntegrationsSwitchCallbackResult = {
    projectId: number;
    orgSlug: string;
    result: IntegrationsSwitchResult;
};

export type IntegrationsSwitchToGitHubAppArgs = {
    integrationId: number;
    repoFullName: string;
    repoExternalId: string;
    installationId: string;
};

export type GitHubDeleteWebhookArgs = {
    accessToken: string;
    repoFullName: string;
    webhookId: string;
};

export type GitLabDeleteWebhookArgs = {
    accessToken: string;
    projectId: number;
    webhookId: string;
};

export type GiteaDeleteWebhookArgs = {
    accessToken: string;
    repoFullName: string;
    webhookId: string;
};

export type RepoFullNameCheckArgs = {
    provider: IntegrationProvider;
    repoFullName: string;
};

export type WebhookIntegrationsArgs = {
    candidates: IntegrationsSchemaTypeForSelect[];
    provider: IntegrationProvider;
};

export type WebhookVerifyArgs = {
    integrations: IntegrationsSchemaTypeForSelect[];
    verify: (secret: string) => boolean;
};

export type IntegrationNewIssueItem = {
    goalId: number;
    description: string;
    integrationId: number;
    issueNumber: number;
    issueState: string;
    note: string | null;
    complete: boolean;
    sourceUrl: string | null;
};

export type IntegrationsUnlinkedTasksArgs = {
    goalId: number;
    sourceUrls: string[];
};

export type IntegrationsUnlinkedTask = {
    id: number;
    sourceUrl: string | null;
};

export type IntegrationsLinkTaskArgs = {
    integrationId: number;
    taskId: number;
    issueNumber: number;
    issueState: string;
};

export type IntegrationsAdoptResult = {
    adoptedTaskIds: number[];
    remaining: IntegrationNewIssueItem[];
};

export const IntegrationsArkTypeSync = type({
    integrationId: '0 < number.integer <= 2147483647',
});

export const IntegrationsArkTypeCommentSettings = type({
    integrationId: '0 < number.integer <= 2147483647',
    'sendComments?': 'boolean',
    'composerDefaultOn?': 'boolean',
});
export type IntegrationsArgCommentSettings = typeof IntegrationsArkTypeCommentSettings.infer;

export const INTEGRATIONS_COMMENT_OUTBOUND_QUEUE = 'integrations-comment-outbound';
export const INTEGRATIONS_COMMENT_SYNC_QUEUE = 'integrations-comment-sync';
export const INTEGRATIONS_COMMENT_SYNC_STALE_MS = 10 * 60 * 1000;
export const INTEGRATIONS_COMMENT_SYNC_EXPIRE_SECONDS = 600;

export type IntegrationRepoVisibility = IntegrationRepoVisibilityDb;
export type IntegrationCommentEvents = IntegrationCommentEventsDb;

export type IntegrationsSyncStatus = 'done' | 'failed' | 'in_progress';
export type IntegrationsSyncReason = 'no_access' | 'provider_error';
export type IntegrationsSyncComments = 'started' | 'already_running' | 'not_started';

export type IntegrationsSyncResponse = {
    synced: number;
    status: IntegrationsSyncStatus;
    reason: IntegrationsSyncReason | null;
    tasksCreated: number;
    comments: IntegrationsSyncComments;
};

export type IntegrationsOutcome<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

export type ProviderRepoArgs = {
    accessToken: string;
    repoFullName: string;
};

export type ProviderIssueCommentsArgs = ProviderRepoArgs & {
    issueNumber: number;
    page?: number;
    since?: string;
};

export type ProviderRepoCommentArgs = ProviderRepoArgs & {
    commentId: string;
};

export type ProviderCreateCommentArgs = ProviderRepoArgs & {
    issueNumber: number;
    body: string;
};

export type ProviderUpdateCommentArgs = ProviderRepoCommentArgs & {
    body: string;
};

export type ProviderRepoWebhookArgs = ProviderRepoArgs & {
    webhookId: string;
};

export type GitHubUpdateWebhookArgs = ProviderRepoWebhookArgs & {
    url: string;
    secret: string;
};

export type GitLabProjectArgs = {
    accessToken: string;
    projectId: number;
};

export type GitLabIssueArgs = GitLabProjectArgs & {
    issueIid: number;
};

export type GitLabNotesArgs = GitLabIssueArgs & {
    page?: number;
    newestFirst?: boolean;
};

export type GitLabNoteArgs = GitLabIssueArgs & {
    noteId: string;
};

export type GitLabCreateNoteArgs = GitLabIssueArgs & {
    body: string;
};

export type GitLabUpdateNoteArgs = GitLabNoteArgs & {
    body: string;
};

export type GitLabWebhookArgs = GitLabProjectArgs & {
    webhookId: string;
};

export type GitLabUpdateWebhookArgs = GitLabWebhookArgs & {
    url: string;
    token: string;
};

export type ProviderRawUser = {
    login?: string;
    username?: string;
    avatar_url?: string | null;
};

export type GitHubRawComment = {
    id: number | string;
    body?: string | null;
    user?: ProviderRawUser | null;
    created_at?: string;
    updated_at?: string;
};

export type GiteaRawComment = GitHubRawComment & {
    pull_request_url?: string | null;
};

export type GitLabRawNote = {
    id: number | string;
    body?: string | null;
    author?: ProviderRawUser | null;
    system?: boolean;
    internal?: boolean;
    confidential?: boolean;
    created_at?: string;
    updated_at?: string;
};

export type GitLabRawIssue = {
    iid: number;
    confidential?: boolean;
};

export type GitHubRawRepo = { private?: boolean };
export type GiteaRawRepo = { private?: boolean };
export type GitLabRawProject = { visibility?: string };
export type GitHubRawWebhook = { config?: { url?: string } };
export type GitLabRawWebhook = { url?: string };

export type GitHubAppCachedEvents = {
    events: string[];
    expiresAt: number;
};

export type IntegrationsProviderComment = {
    id: string;
    body: string;
    login: string;
    avatarUrl: string | null;
    createdAt: Date;
    updatedAt: Date;
    hidden: boolean;
};

export type IntegrationsProviderPage = {
    comments: IntegrationsProviderComment[];
    size: number;
};

export type IntegrationsProviderErrorKind = 'rate_limited' | 'no_access' | 'not_found' | 'too_long' | 'invalid' | 'provider_error';

export type IntegrationsProviderErrorArgs = {
    kind: IntegrationsProviderErrorKind;
    status: number | null;
    retryAfterSeconds: number | null;
};

export type IntegrationsCommentTarget = {
    integration: IntegrationsSchemaTypeForSelect;
    accessToken: string;
    issueNumber: number;
};

export type IntegrationsProviderUpdateArgs = {
    commentId: string;
    body: string;
};

export type IntegrationsIssueRefArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    issueNumber: number;
};

export type IntegrationsCommentRefArgs = IntegrationsIssueRefArgs & {
    commentId: string;
};

export type IntegrationsReconcileBudget = {
    deadline: number;
    maxRequests: number;
};

export type IntegrationsReconcileArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    mapping: IntegrationTaskMapSchemaTypeForSelect;
    budget: IntegrationsReconcileBudget;
    accessToken?: string;
};

export type IntegrationsRenewedAccess = {
    integration: IntegrationsSchemaTypeForSelect;
    accessToken: string;
};

export type IntegrationsReconcileStatus = 'done' | 'partial' | 'failed';
export type IntegrationsReconcileReason = 'rate_limited' | 'no_access' | 'provider_error' | 'too_many_comments' | 'budget_exceeded';

export type IntegrationsReconcileResult = {
    status: IntegrationsReconcileStatus;
    reason: IntegrationsReconcileReason | null;
    imported: number;
    updated: number;
    deleted: number;
    requests: number;
    retryAfterSeconds: number | null;
    stopKind: IntegrationsProviderErrorKind | null;
    tokenRejected: boolean;
};

export type IntegrationsReconcileStop = {
    status: IntegrationsReconcileStatus;
    reason: IntegrationsReconcileReason;
    retryAfterSeconds: number | null;
    kind: IntegrationsProviderErrorKind | null;
    tokenRejected: boolean;
};

export type IntegrationsReconcileListing = {
    comments: IntegrationsProviderComment[];
    complete: boolean;
    stop: IntegrationsReconcileStop | null;
};

export type IntegrationsReconcileStepArgs = {
    provider: IntegrationsProviderCommentsLike;
    budget: IntegrationsReconcileBudget;
};

export type IntegrationsReconcileConfirmArgs = IntegrationsReconcileStepArgs & {
    candidates: string[];
};

export type IntegrationsReconcileConfirmed = {
    deletedIds: string[];
    stop: IntegrationsReconcileStop | null;
};

export type IntegrationsProviderCommentsLike = {
    requests: number;
    readonly paged: boolean;
    listPage(page: number): Promise<IntegrationsProviderPage>;
    get(commentId: string): Promise<IntegrationsProviderComment | null>;
};

export type IntegrationsMappedTask = {
    mapping: IntegrationTaskMapSchemaTypeForSelect;
    integration: IntegrationsSchemaTypeForSelect;
    goalId: number;
};

export type IntegrationsMappedIssueArgs = {
    integrationId: number;
    issueNumber: number;
};

export type IntegrationsMappingClaim = 'open' | 'manual' | 'job';

export type IntegrationsClaimArgs = {
    mappingId: number;
    kind: IntegrationsMappingClaim;
};

export type IntegrationsManualRetry = {
    leaseBusy: boolean;
    retryAfterSeconds: number;
};

export type IntegrationsStartCommentSyncArgs = {
    integrationId: number;
    issuesTotal: number;
};

export type IntegrationsJobMappingsArgs = {
    integrationId: number;
    projectId: number;
    afterIssueNumber: number | null;
    limit: number;
};

export type IntegrationsCommentSyncProgressArgs = {
    integrationId: number;
    runStartedAt: Date;
    cursor: number | null;
    result: IntegrationCommentSyncResultDb;
    resumeInSeconds?: number;
};

export type IntegrationsCommentSyncRunArgs = {
    integrationId: number;
    runStartedAt: Date;
};

export type IntegrationsCommentSyncFinishArgs = {
    integrationId: number;
    runStartedAt: Date;
    state: IntegrationCommentSyncStateDb;
    result: IntegrationCommentSyncResultDb;
};

export type IntegrationsCommentSettingsUpdate = {
    integrationId: number;
    sendComments?: boolean;
    composerDefaultOn?: boolean;
    repoVisibility?: IntegrationRepoVisibilityDb;
};

export type IntegrationsVisibilityArgs = {
    integrationId: number;
    visibility: IntegrationRepoVisibilityDb;
};

export type IntegrationsCommentEventsArgs = {
    integrationId: number;
    commentEvents: IntegrationCommentEventsDb;
};

export type IntegrationsUpdateWebhookArgs = {
    integrationId: number;
    webhookId: string;
    webhookSecretEncrypted: string;
    commentEvents: IntegrationCommentEventsDb | null;
};

export type IntegrationsSyncJobData = {
    integrationId: number;
    runStartedAt: string;
};

export type IntegrationsSyncJobEnqueueArgs = IntegrationsSyncJobData & {
    startAfter?: number;
};

export type IntegrationsOutboundJobData = {
    commentId: number;
};

export type IntegrationsOutboundEnqueueArgs = IntegrationsOutboundJobData & {
    startAfter?: number;
};

export type IntegrationsOutboundTarget = {
    integration: IntegrationsSchemaTypeForSelect;
    mapping: IntegrationTaskMapSchemaTypeForSelect;
    provider: CommentProvider;
};

export type IntegrationsOutboundTargetArgs = {
    taskId: number;
    integrationId?: number | null;
};

export type IntegrationsOutboundTargetResult =
    | { ok: true; target: IntegrationsOutboundTarget }
    | { ok: false; reason: 'not_linked' | 'sending_off'; provider: CommentProvider | null };

export type IntegrationsOutboundAction = 'none' | 'post' | 'update' | 'confirm' | 'delete';

export type IntegrationsOutboundUrlArgs = {
    target: IntegrationsOutboundTarget;
    commentId: string;
};

export type IntegrationsOutboundStepArgs = {
    row: CommentsSchemaTypeForSelect;
    target: IntegrationsOutboundTarget;
    comments: IntegrationsProviderCommentsLikeFull;
};

export type IntegrationsProviderCommentsLikeFull = IntegrationsProviderCommentsLike & {
    create(body: string): Promise<string>;
    update(args: IntegrationsProviderUpdateArgs): Promise<boolean>;
    remove(commentId: string): Promise<void>;
    recent(since: Date): Promise<IntegrationsProviderComment[]>;
};

export type IntegrationsOutboundFailureArgs = {
    row: CommentsSchemaTypeForSelect;
    target: IntegrationsOutboundTarget;
    error: IntegrationsProviderErrorLike;
};

export type IntegrationsProviderErrorLike = {
    kind: IntegrationsProviderErrorKind;
    status: number | null;
    retryAfterSeconds: number | null;
    readonly retryable: boolean;
};

export type IntegrationsOutboundRemoteArgs = {
    target: IntegrationsOutboundTarget;
    renew: boolean;
};

export type IntegrationsOutboundStatusArgs = {
    row: CommentsSchemaTypeForSelect | null;
    goalId: number;
};

export type IntegrationsCommentEvent = {
    action: 'created' | 'edited' | 'deleted';
    issueNumber: number;
    comment: IntegrationsProviderComment;
    // GitLab names the editor in an update, not the author: the stored login stays
    authorKnown: boolean;
};

export type IntegrationsApplyCommentEventArgs = {
    integrations: IntegrationsSchemaTypeForSelect[];
    event: IntegrationsCommentEvent;
};

export type IntegrationsApplyToIntegrationArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    event: IntegrationsCommentEvent;
};

export type IntegrationsProviderCommentInput = {
    id: unknown;
    body: unknown;
    login: unknown;
    avatarUrl: unknown;
    createdAt: unknown;
    updatedAt: unknown;
    hidden: boolean;
    requireContent: boolean;
};

export type IntegrationsImportArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    mapped: IntegrationsMappedTask;
    comments: IntegrationsProviderComment[];
    deletedIds: string[];
    authorKnown: boolean;
};

export type IntegrationsTaskCommentsViewer = {
    canAdd: boolean;
    canPostExternal: boolean;
    login: string | null;
};

export type IntegrationsDescribeArgs = {
    taskId: number;
    viewer: IntegrationsTaskCommentsViewer;
};

export type IntegrationsTaskCommentsExternal = {
    provider: CommentProvider;
    issueUrl: string;
    syncedAt: string | null;
    canSync: boolean;
    sending: {
        enabled: boolean;
        defaultOn: boolean;
        repoPublic: boolean;
        canPost: boolean;
        postAs: string;
    };
    reconcile: 'started' | 'throttled' | 'unavailable';
};

export type IntegrationsTaskSyncResult = {
    status: 'done' | 'partial' | 'failed' | 'in_progress';
    reason: IntegrationsReconcileReason | null;
    imported: number;
    updated: number;
    deleted: number;
    syncedAt: string;
};

export type IntegrationsTaskSyncArgs = {
    taskId: number;
    userId: number;
};

export type IntegrationsTaskSyncOutcome =
    | { ok: true; data: IntegrationsTaskSyncResult }
    | { ok: false; code: 'not_linked' | 'integration_off' }
    | { ok: false; code: 'throttled'; retryAfterSeconds: number };

export type IntegrationsBackgroundReconcileArgs = {
    mapped: IntegrationsMappedTask;
    budget: IntegrationsReconcileBudget;
};

export type IntegrationsJobProgress = {
    result: IntegrationCommentSyncResultDb;
    cursor: number | null;
};

export type IntegrationsJobRecordArgs = {
    data: IntegrationsSyncJobData;
    runStartedAt: Date;
    progress: IntegrationsJobProgress;
    resumeInSeconds?: number;
};

export type IntegrationsJobContinueArgs = {
    data: IntegrationsSyncJobData;
    runStartedAt: Date;
    progress: IntegrationsJobProgress;
    seconds: number;
};

export type IntegrationsJobIssueArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    mapping: IntegrationTaskMapSchemaTypeForSelect;
    budget: IntegrationsReconcileBudget;
};

export type IntegrationsJobFinishArgs = {
    data: IntegrationsSyncJobData;
    runStartedAt: Date;
    progress: IntegrationsJobProgress;
    state: IntegrationCommentSyncStateDb;
    reason: IntegrationCommentSyncReasonDb | null;
};

export type IntegrationsIssueSyncArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    accessToken: string;
};

export type IntegrationsVisibilityFetchArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    accessToken: string | null;
};

export type IntegrationsCommentEventsEnsureArgs = {
    integration: IntegrationsSchemaTypeForSelect;
    accessToken: string | null;
};
