import { type } from 'arktype';
import type { Request } from 'express';
import type { AppUser } from '../../core/AppUser';
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas';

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

export type IntegrationPublic = Pick<
    IntegrationsSchemaTypeForSelect,
    'id' | 'provider' | 'authType' | 'repoFullName' | 'repoExternalId' | 'projectId' | 'isActive' | 'createdAt' | 'updatedAt'
>;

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
