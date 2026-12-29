import jwt from 'jsonwebtoken';
import type { AppUser } from '../../core/AppUser';
import { encrypt, decrypt } from '../../utils/crypto';

import { logError } from '../../utils/api';
import { $logger } from '../../modules/logget';
import { eventBus } from '../../core/EventBus';

import { IntegrationsRepository } from './IntegrationsRepository';
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas';
import {
    INTEGRATIONS_OAUTH_STATE_TTL_SECONDS,
    type CompleteOAuthCallbackArgs,
    type GetOAuthUrlArgs,
    type GitHubAppInstallationReposArgs,
    type IntegrationIssueEventArgs,
    type IntegrationNewIssueItem,
    type IntegrationsAdoptResult,
    type IntegrationTasksSyncedArgs,
    type IntegrationProvider,
    type IntegrationPublic,
    type IntegrationsConfig,
    type IntegrationsSelectGitHubAppRepoArgs,
    type IntegrationsSwitchCallbackArgs,
    type IntegrationsSwitchCallbackResult,
    type IntegrationsSwitchResult,
    type IntegrationsSwitchTargetArgs,
    type WebhookIntegrationsArgs,
    type WebhookVerifyArgs,
    type IntegrationsArgAdd,
    type IntegrationsArgDelete,
    type IntegrationsArgFetch,
    type IntegrationsArgSelectRepo,
    type IntegrationsArgToggle,
    type OAuthStatePayload,
    type RepoItemForClient,
    type IntegrationsTasksCompleteArgs,
    type VerifyOAuthStateArgs,
    type IntegrationsApplyCommentEventArgs,
    type IntegrationsArgCommentSettings,
    type IntegrationsOutcome,
    type IntegrationsSyncResponse,
    type IntegrationRepoVisibility,
    type IntegrationsIssueSyncArgs,
    type IntegrationsVisibilityFetchArgs,
} from './types';
import { randomBytes } from 'crypto';
import { IntegrationsCommentEvents } from './IntegrationsCommentEvents';
import { IntegrationsCommentSyncJob } from './IntegrationsCommentSyncJob';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsProviderError } from './IntegrationsProviderError';
import { IntegrationsWebhookComments } from './IntegrationsWebhookComments';
import { safeCompareHex, sha256Hex } from '../oauth/oauth.utils';
import { getGitHubOAuthUrl, exchangeGitHubCode, fetchGitHubRepos, fetchGitHubIssues, fetchGitHubRepo, createGitHubWebhook, deleteGitHubWebhook, revokeGitHubOAuthToken, updateGitHubIssueState, GITHUB_BASE_URL } from './providers/github.provider';
import {
    exchangeGitHubAppCode,
    fetchGitHubAppUserRepos,
    forgetGitHubAppInstallationTokens,
    getGitHubAppAuthorizeUrl,
    getGitHubAppInstallUrl,
    isGitHubAppConfigured,
} from './providers/github-app.provider';
import { getGitLabOAuthUrl, exchangeGitLabCode, fetchGitLabRepos, fetchGitLabIssues, fetchGitLabProject, createGitLabWebhook, deleteGitLabWebhook, updateGitLabIssueState, GITLAB_BASE_URL } from './providers/gitlab.provider';
import { getGiteaOAuthUrl, exchangeGiteaCode, fetchGiteaRepos, fetchGiteaIssues, fetchGiteaRepo, createGiteaWebhook, deleteGiteaWebhook, updateGiteaIssueState, GITEA_BASE_URL } from './providers/gitea.provider';
import { isValidRepoFullName } from './integrations.utils';

export class IntegrationsManager {
    public readonly repository: IntegrationsRepository;
    private readonly access: IntegrationsProviderAccess;

    constructor(_user: AppUser) {
        this.repository = new IntegrationsRepository();
        this.access = new IntegrationsProviderAccess();
    }

    async create(data: IntegrationsArgAdd): Promise<IntegrationPublic | false> {
        if (!isValidRepoFullName({ provider: data.provider, repoFullName: data.repoFullName })) return false;
        return this.repository.create(data);
    }

    async delete(data: IntegrationsArgDelete): Promise<boolean> {
        const integration = await this.repository.fetchById(data.id);
        const deleted = await this.repository.delete(data);
        if (deleted && integration) {
            this.releaseProviderAccess(integration).catch(logError);
        }
        return deleted;
    }

    async toggle(data: IntegrationsArgToggle): Promise<IntegrationPublic | false> {
        const result = await this.repository.toggle(data);
        if (result && data.isActive) {
            this.syncIssues(data.id).catch(logError);
        }
        return result;
    }

    async fetch(data: IntegrationsArgFetch): Promise<IntegrationPublic[]> {
        const projectId = Number(data.projectId);
        if (isNaN(projectId)) return [];
        return this.repository.fetchByProjectId(projectId);
    }

    getOAuthUrl(args: GetOAuthUrlArgs): string {
        const payload: OAuthStatePayload = {
            userId: args.userId,
            projectId: args.projectId,
            provider: args.provider,
            nonceHash: sha256Hex(args.nonce),
            authType: args.authType,
            switchIntegrationId: args.switchIntegrationId,
        };
        const state = jwt.sign(payload, process.env.JWT_SIGN as string, {
            expiresIn: INTEGRATIONS_OAUTH_STATE_TTL_SECONDS,
        });

        if (args.provider === 'github') {
            return args.authType === 'github_app' ? getGitHubAppAuthorizeUrl(state) : getGitHubOAuthUrl(state);
        } else if (args.provider === 'gitlab') {
            return getGitLabOAuthUrl(state);
        }
        return getGiteaOAuthUrl(state);
    }

    verifyOAuthState(args: VerifyOAuthStateArgs): OAuthStatePayload {
        const payload = jwt.verify(args.state, process.env.JWT_SIGN as string) as OAuthStatePayload;

        if (payload.provider !== args.provider) {
            $logger.error({ provider: args.provider, payloadProvider: payload.provider }, '[integrations] provider mismatch in state');
            throw new Error('Provider mismatch in state');
        }
        if (!args.nonce || typeof payload.nonceHash !== 'string' || !safeCompareHex(payload.nonceHash, sha256Hex(args.nonce))) {
            $logger.error({ provider: args.provider, userId: payload.userId }, '[integrations] OAuth callback nonce does not match the state');
            throw new Error('OAuth callback was not started by this browser');
        }
        return payload;
    }

    async completeOAuthCallback(args: CompleteOAuthCallbackArgs): Promise<{ projectId: number; orgSlug: string }> {
        const { provider, code, payload } = args;
        const authType = provider === 'github' && payload.authType === 'github_app' ? 'github_app' : 'oauth';
        $logger.debug({ provider }, '[integrations] completeOAuthCallback start');

        const userLogin = await this.repository.fetchUserLogin(payload.userId);
        if (!userLogin) {
            $logger.error({ userId: payload.userId }, '[integrations] user not found during OAuth callback');
            throw new Error('User not found');
        }

        let accessTokenEncrypted: string;
        let refreshTokenEncrypted: string | null = null;

        if (authType === 'github_app') {
            accessTokenEncrypted = encrypt(await exchangeGitHubAppCode(code));
        } else if (provider === 'github') {
            const accessToken = await exchangeGitHubCode(code);
            accessTokenEncrypted = encrypt(accessToken);
        } else if (provider === 'gitlab') {
            const tokens = await exchangeGitLabCode(code);
            accessTokenEncrypted = encrypt(tokens.accessToken);
            refreshTokenEncrypted = encrypt(tokens.refreshToken);
        } else if (provider === 'gitea') {
            const tokens = await exchangeGiteaCode(code);
            accessTokenEncrypted = encrypt(tokens.accessToken);
            refreshTokenEncrypted = tokens.refreshToken ? encrypt(tokens.refreshToken) : null;
        } else {
            throw new Error(`Unknown provider: ${provider}`);
        }

        const created = await this.repository.createWithToken({
            provider: provider as IntegrationProvider,
            authType,
            projectId: payload.projectId,
            accessTokenEncrypted,
            refreshTokenEncrypted,
        });
        if (!created) {
            throw new Error('Failed to store integration record');
        }

        // The app routes are /:orgSlug/:projectId/... — redirect must use the slug
        // of the project's organization, falling back to the user login for legacy
        // projects without an organization.
        const orgSlug = await this.repository.fetchProjectOrgSlug(payload.projectId) ?? userLogin;

        $logger.debug({ provider, projectId: payload.projectId, orgSlug }, '[integrations] OAuth callback completed');
        return { projectId: payload.projectId, orgSlug };
    }

    async canSwitchToGitHubApp(args: IntegrationsSwitchTargetArgs): Promise<boolean> {
        const integration = await this.repository.fetchById(args.integrationId);
        return this.isSwitchableToGitHubApp(integration) && integration?.projectId === args.projectId;
    }

    async completeSwitchCallback(args: IntegrationsSwitchCallbackArgs): Promise<IntegrationsSwitchCallbackResult> {
        const { payload } = args;
        const userLogin = await this.repository.fetchUserLogin(payload.userId);
        if (!userLogin) {
            throw new Error('User not found');
        }
        const orgSlug = await this.repository.fetchProjectOrgSlug(payload.projectId) ?? userLogin;
        const result = await this.switchToGitHubApp(args);
        $logger.debug({ integrationId: payload.switchIntegrationId, result }, '[integrations] switch to GitHub App finished');
        return { projectId: payload.projectId, orgSlug, result };
    }

    private async switchToGitHubApp(args: IntegrationsSwitchCallbackArgs): Promise<IntegrationsSwitchResult> {
        const { payload } = args;
        const integration = await this.repository.fetchById(payload.switchIntegrationId as number);
        if (!integration || !this.isSwitchableToGitHubApp(integration) || integration.projectId !== payload.projectId) {
            return 'not_switchable';
        }

        const repos = await fetchGitHubAppUserRepos(await exchangeGitHubAppCode(args.code));
        const repo = repos.find((r) => r.full_name.toLowerCase() === integration.repoFullName?.toLowerCase());
        if (!repo || !repo.canManageIssues) {
            return 'app_not_installed';
        }
        if (integration.repoExternalId && integration.repoExternalId !== String(repo.id)) {
            return 'not_switchable';
        }
        if (await this.repository.existsRepoInProject(integration.projectId, repo.full_name, integration.id)) {
            return 'not_switchable';
        }

        const switched = await this.repository.switchToGitHubApp({
            integrationId: integration.id,
            repoFullName: repo.full_name,
            repoExternalId: String(repo.id),
            installationId: repo.installationId,
        });
        if (!switched) return 'not_switchable';

        await this.releaseProviderAccess(integration);
        this.syncIssues(integration.id).catch(logError);
        return 'switched';
    }

    private isSwitchableToGitHubApp(integration: IntegrationsSchemaTypeForSelect | undefined): boolean {
        return !!integration
            && integration.provider === 'github'
            && integration.authType === 'oauth'
            && !!integration.repoFullName;
    }

    private async releaseProviderAccess(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        await this.removeProviderWebhook(integration);
        await this.revokeGitHubOAuthToken(integration);
    }

    private async revokeGitHubOAuthToken(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        if (integration.provider !== 'github' || integration.authType !== 'oauth' || !integration.accessTokenEncrypted) return;

        try {
            const accessToken = decrypt(integration.accessTokenEncrypted);
            const others = await this.repository.fetchOtherGitHubOAuthTokens(integration.id);
            if (others.some((encrypted) => decrypt(encrypted) === accessToken)) return;

            await revokeGitHubOAuthToken(accessToken);
        } catch (err: any) {
            $logger.error(
                { integrationId: integration.id, status: err?.response?.status, message: err?.message },
                '[integrations] could not revoke the GitHub OAuth token',
            );
        }
    }

    private async removeProviderWebhook(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        if (integration.authType === 'github_app' || !integration.webhookId || !integration.repoFullName) return;

        try {
            const accessToken = await this.getAccessToken(integration);
            if (!accessToken) return;

            if (integration.provider === 'github') {
                await deleteGitHubWebhook({ accessToken, repoFullName: integration.repoFullName, webhookId: integration.webhookId });
            } else if (integration.provider === 'gitlab' && integration.repoExternalId) {
                await deleteGitLabWebhook({ accessToken, projectId: Number(integration.repoExternalId), webhookId: integration.webhookId });
            } else if (integration.provider === 'gitea') {
                await deleteGiteaWebhook({ accessToken, repoFullName: integration.repoFullName, webhookId: integration.webhookId });
            }
        } catch (err: any) {
            $logger.error(
                { integrationId: integration.id, provider: integration.provider, status: err?.response?.status, message: err?.message },
                '[integrations] could not remove the repository webhook at the provider',
            );
        }
    }

    async fetchRepos(integrationId: number): Promise<RepoItemForClient[]> {
        const integration = await this.repository.fetchById(integrationId);
        if (!integration || !integration.accessTokenEncrypted) return [];

        if (integration.authType === 'github_app') {
            const repos = await fetchGitHubAppUserRepos(decrypt(integration.accessTokenEncrypted));
            return repos.filter((r) => r.canManageIssues).map((r) => ({
                id: r.id,
                fullName: r.full_name,
                name: r.name,
                isPrivate: r.private,
                description: r.description,
                url: r.html_url,
            }));
        }

        const accessToken = await this.getAccessToken(integration);
        if (!accessToken) return [];

        if (integration.provider === 'github') {
            const repos = await fetchGitHubRepos(accessToken);
            return repos.map((r) => ({
                id: r.id,
                fullName: r.full_name,
                name: r.name,
                isPrivate: r.private,
                description: r.description,
                url: r.html_url,
            }));
        } else if (integration.provider === 'gitlab') {
            const repos = await fetchGitLabRepos(accessToken);
            return repos.map((r) => ({
                id: r.id,
                fullName: r.path_with_namespace,
                name: r.name,
                isPrivate: r.visibility === 'private',
                description: r.description,
                url: r.web_url,
            }));
        } else if (integration.provider === 'gitea') {
            const repos = await fetchGiteaRepos(accessToken);
            return repos.map((r) => ({
                id: r.id,
                fullName: r.full_name,
                name: r.name,
                isPrivate: r.private,
                description: r.description,
                url: r.html_url,
            }));
        }

        return [];
    }

    async selectRepo(data: IntegrationsArgSelectRepo): Promise<IntegrationPublic | false> {
        const integration = await this.repository.fetchById(data.integrationId);
        if (!integration) return false;

        if (integration.authType === 'github_app') {
            return this.selectGitHubAppRepo({ integration, repoExternalId: data.repoExternalId });
        }

        if (integration.repoFullName) return false;

        const repo = (await this.fetchRepos(integration.id)).find((r) => String(r.id) === data.repoExternalId);
        if (!repo) {
            $logger.error({ integrationId: integration.id }, '[integrations] selected repository is not in the list the provider returned');
            return false;
        }

        const exists = await this.repository.existsRepoInProject(integration.projectId, repo.fullName, data.integrationId);
        if (exists) {
            $logger.debug({ integrationId: data.integrationId, repoFullName: repo.fullName, projectId: integration.projectId }, '[integrations] repo already connected to project, skipping');
            return false;
        }

        const result = await this.repository.updateRepo({
            integrationId: integration.id,
            repoFullName: repo.fullName,
            repoExternalId: String(repo.id),
            repoVisibility: repo.isPrivate ? 'private' : 'public',
        });
        if (result) {
            $logger.debug({ integrationId: data.integrationId, repoFullName: repo.fullName }, '[integrations] repo selected, starting sync and webhook registration');
            this.syncIssues(data.integrationId).catch(logError);
            this.registerWebhook(data.integrationId).catch(logError);
        }
        return result;
    }

    private async selectGitHubAppRepo(args: IntegrationsSelectGitHubAppRepoArgs): Promise<IntegrationPublic | false> {
        const { integration } = args;
        if (integration.installationId || !integration.accessTokenEncrypted) return false;

        const repos = await fetchGitHubAppUserRepos(decrypt(integration.accessTokenEncrypted));
        const repo = repos.find((r) => String(r.id) === args.repoExternalId);
        if (!repo || !repo.canManageIssues) {
            $logger.error({ integrationId: integration.id }, '[integrations] GitHub App repo is not manageable by the connecting user');
            return false;
        }

        const exists = await this.repository.existsRepoInProject(integration.projectId, repo.full_name, integration.id);
        if (exists) return false;

        const result = await this.repository.connectGitHubAppRepo({
            integrationId: integration.id,
            repoFullName: repo.full_name,
            repoExternalId: String(repo.id),
            installationId: repo.installationId,
            repoVisibility: repo.private ? 'private' : 'public',
        });
        if (result) {
            this.syncIssues(integration.id).catch(logError);
        }
        return result;
    }

    getConfig(): IntegrationsConfig {
        return {
            githubApp: {
                enabled: isGitHubAppConfigured(),
                installUrl: getGitHubAppInstallUrl(),
            },
        };
    }

    webhookCandidates(args: WebhookIntegrationsArgs): IntegrationsSchemaTypeForSelect[] {
        return args.candidates.filter((i) => i.provider === args.provider && i.authType === 'oauth');
    }

    verifiedWebhookIntegrations(args: WebhookVerifyArgs): IntegrationsSchemaTypeForSelect[] {
        return args.integrations.filter((integration) => {
            if (!integration.webhookSecretEncrypted) return false;
            try {
                return args.verify(decrypt(integration.webhookSecretEncrypted));
            } catch {
                return false;
            }
        });
    }

    async applyIssueEvent(args: IntegrationIssueEventArgs): Promise<void> {
        const { action, issue } = args;
        if (!action) return;

        for (const integration of args.integrations) {
            const mapping = await this.repository.fetchMappingByIssueNumber(integration.id, issue.number);

            if (action === 'opened') {
                if (mapping) continue;
                const { adoptedTaskIds } = await this.adoptExistingTasks([{
                    goalId: integration.projectId,
                    description: issue.title,
                    integrationId: integration.id,
                    issueNumber: issue.number,
                    issueState: 'open',
                    note: issue.body,
                    complete: false,
                    sourceUrl: args.sourceUrl,
                }]);
                if (adoptedTaskIds.length > 0) {
                    this.emitTasksSynced({ goalId: integration.projectId, taskIds: adoptedTaskIds, kind: 'updated' });
                    continue;
                }
                const created = await this.repository.createTaskAndMapping(
                    integration.projectId,
                    issue.title,
                    integration.id,
                    issue.number,
                    'open',
                    issue.body,
                    false,
                    args.sourceUrl,
                );
                if (created) {
                    this.emitTasksSynced({ goalId: integration.projectId, taskIds: [created.taskId], kind: 'created' });
                }
                continue;
            }

            if (!mapping) continue;

            if (action === 'edited') {
                await this.repository.updateTaskTitleAndNote(mapping.taskId, issue.title, issue.body);
            } else if (action === 'closed') {
                await this.repository.updateTaskComplete(mapping.taskId, true);
                await this.repository.updateMappingState(mapping.id, 'closed');
            } else if (action === 'reopened') {
                await this.repository.updateTaskComplete(mapping.taskId, false);
                await this.repository.updateMappingState(mapping.id, 'open');
            }
            this.emitTasksSynced({ goalId: integration.projectId, taskIds: [mapping.taskId], kind: 'updated' });
        }
    }

    private async adoptExistingTasks(items: IntegrationNewIssueItem[]): Promise<IntegrationsAdoptResult> {
        const sourceUrls = items.map((item) => item.sourceUrl).filter((url): url is string => !!url);
        if (sourceUrls.length === 0) return { adoptedTaskIds: [], remaining: items };

        const unlinked = await this.repository.fetchUnlinkedTasksBySourceUrls({ goalId: items[0].goalId, sourceUrls });
        const taskIdBySourceUrl = new Map<string, number>();
        for (const task of unlinked) {
            if (task.sourceUrl && !taskIdBySourceUrl.has(task.sourceUrl)) taskIdBySourceUrl.set(task.sourceUrl, task.id);
        }

        const adoptedTaskIds: number[] = [];
        const remaining: IntegrationNewIssueItem[] = [];
        for (const item of items) {
            const taskId = item.sourceUrl ? taskIdBySourceUrl.get(item.sourceUrl) : undefined;
            if (!taskId) {
                remaining.push(item);
                continue;
            }
            const linked = await this.repository.linkTaskToIssue({
                integrationId: item.integrationId,
                taskId,
                issueNumber: item.issueNumber,
                issueState: item.issueState,
            });
            if (!linked) continue;
            await this.repository.updateTaskComplete(taskId, item.complete).catch(logError);
            await this.repository.updateTaskTitleAndNote(taskId, item.description, item.note).catch(logError);
            adoptedTaskIds.push(taskId);
        }

        return { adoptedTaskIds, remaining };
    }

    private emitTasksSynced(args: IntegrationTasksSyncedArgs): void {
        if (args.taskIds.length === 0) return;
        eventBus.emit('integration.tasksSynced', args);
    }

    async onGitHubAppInstallationRemoved(installationId: string): Promise<void> {
        forgetGitHubAppInstallationTokens(installationId);
        await this.repository.deactivateByInstallation(installationId);
    }

    async onGitHubAppRepositoriesRemoved(args: GitHubAppInstallationReposArgs): Promise<void> {
        forgetGitHubAppInstallationTokens(args.installationId);
        await this.repository.deactivateByInstallationRepos(args);
    }

    private hasCredentials(integration: IntegrationsSchemaTypeForSelect): boolean {
        return this.access.hasCredentials(integration);
    }

    async applyCommentEvent(args: IntegrationsApplyCommentEventArgs): Promise<void> {
        await new IntegrationsWebhookComments().apply(args);
    }

    async markAppCommentEventsSubscribed(integrations: IntegrationsSchemaTypeForSelect[]): Promise<void> {
        const events = new IntegrationsCommentEvents();
        for (const integration of integrations) await events.markSubscribed(integration);
    }

    async sync(integrationId: number): Promise<IntegrationsOutcome<IntegrationsSyncResponse>> {
        const integration = await this.repository.fetchById(integrationId);
        if (!integration) return { ok: false, status: 404, message: 'Integration not found' };
        if (!integration.isActive) return { ok: false, status: 409, message: 'The integration is turned off' };
        if (!integration.repoFullName) return { ok: false, status: 409, message: 'No repository is selected for this integration' };
        if (!(await this.repository.claimSyncLease(integration.id))) {
            return { ok: true, data: { synced: 0, status: 'in_progress', reason: null, tasksCreated: 0, comments: 'not_started' } };
        }

        try {
            let tasksCreated: number;
            let accessToken: string | null = null;
            try {
                accessToken = this.hasCredentials(integration) ? await this.getAccessToken(integration) : null;
                if (!accessToken) throw new IntegrationsProviderError({ kind: 'no_access', status: null, retryAfterSeconds: null });
                tasksCreated = await this.runIssueSync({ integration, accessToken });
            } catch (error) {
                const failure = IntegrationsProviderError.from(error);
                $logger.warn({ integrationId, kind: failure.kind, status: failure.status }, '[integrations] manual sync failed');
                const reason = failure.kind === 'no_access' || failure.kind === 'not_found' ? 'no_access' : 'provider_error';
                return { ok: true, data: { synced: 0, status: 'failed', reason, tasksCreated: 0, comments: 'not_started' } };
            }

            await new IntegrationsCommentEvents().ensureWith({ integration, accessToken });
            const visibility = await this.fetchVisibility({ integration, accessToken });
            if (visibility) await this.repository.updateRepoVisibility({ integrationId, visibility });
            const comments = await new IntegrationsCommentSyncJob().start(integration);
            return { ok: true, data: { synced: tasksCreated, status: 'done', reason: null, tasksCreated, comments } };
        } finally {
            await this.repository.releaseSyncLease(integration.id);
        }
    }

    async updateCommentSettings(args: IntegrationsArgCommentSettings): Promise<IntegrationsOutcome<IntegrationPublic>> {
        const integration = await this.repository.fetchById(args.integrationId);
        if (!integration) return { ok: false, status: 404, message: 'Integration not found' };
        if (!integration.repoFullName) return { ok: false, status: 409, message: 'No repository is selected for this integration' };

        const fetched = args.sendComments === true ? await this.fetchVisibility({ integration, accessToken: null }) : null;
        const repoVisibility = fetched ?? undefined;
        const updated = await this.repository.updateCommentSettings({
            integrationId: integration.id,
            sendComments: args.sendComments,
            composerDefaultOn: args.composerDefaultOn,
            repoVisibility,
        });
        if (!updated) return { ok: false, status: 404, message: 'Integration not found' };
        return { ok: true, data: updated };
    }

    private async fetchVisibility(args: IntegrationsVisibilityFetchArgs): Promise<IntegrationRepoVisibility | null> {
        const { integration } = args;
        const repoFullName = integration.repoFullName;
        if (!repoFullName) return null;
        try {
            const accessToken = args.accessToken ?? (await this.getAccessToken(integration));
            if (!accessToken) return null;
            if (integration.provider === 'gitlab') {
                const project = await fetchGitLabProject({ accessToken, projectId: Number(integration.repoExternalId) });
                return project.visibility === 'private' || project.visibility === 'internal' || project.visibility === 'public' ? project.visibility : null;
            }
            const repo = integration.provider === 'gitea'
                ? await fetchGiteaRepo({ accessToken, repoFullName })
                : await fetchGitHubRepo({ accessToken, repoFullName });
            return typeof repo.private === 'boolean' ? (repo.private ? 'private' : 'public') : null;
        } catch (err: any) {
            $logger.warn({ integrationId: integration.id, status: err?.response?.status }, '[integrations] repository visibility could not be read');
            return null;
        }
    }

    private async registerWebhook(integrationId: number): Promise<void> {
        const integration = await this.repository.fetchById(integrationId);
        if (!integration || integration.authType === 'github_app' || !integration.accessTokenEncrypted || !integration.repoFullName) return;

        const apiUrl = process.env.API_URL;
        if (!apiUrl) return;

        const accessToken = await this.getAccessToken(integration);
        if (!accessToken) {
            $logger.error({ integrationId, provider: integration.provider }, '[integrations] registerWebhook failed: no access token');
            return;
        }

        const webhookSecret = randomBytes(32).toString('hex');
        const webhookUrl = `${apiUrl}/module/integrations/webhook/${integration.provider}`;

        let webhookId: string;

        if (integration.provider === 'github') {
            const result = await createGitHubWebhook(accessToken, integration.repoFullName, webhookUrl, webhookSecret);
            webhookId = String(result.id);
        } else if (integration.provider === 'gitlab' && integration.repoExternalId) {
            const result = await createGitLabWebhook(accessToken, Number(integration.repoExternalId), webhookUrl, webhookSecret);
            webhookId = String(result.id);
        } else if (integration.provider === 'gitea') {
            const result = await createGiteaWebhook({
                accessToken,
                repoFullName: integration.repoFullName,
                webhookUrl,
                secret: webhookSecret,
            });
            webhookId = String(result.id);
        } else {
            return;
        }

        $logger.debug({ integrationId, provider: integration.provider, webhookId }, '[integrations] webhook registered');
        await this.repository.updateWebhook({ integrationId, webhookId, webhookSecretEncrypted: encrypt(webhookSecret), commentEvents: 'subscribed' });
    }

    async syncIssues(integrationId: number): Promise<number> {
        const integration = await this.repository.fetchById(integrationId);
        if (!integration || !integration.isActive || !this.hasCredentials(integration) || !integration.repoFullName) return 0;
        const accessToken = await this.getAccessToken(integration);
        if (!accessToken) {
            $logger.error({ integrationId, provider: integration.provider }, '[integrations] syncIssues failed: no access token');
            return 0;
        }
        return this.runIssueSync({ integration, accessToken });
    }

    private async runIssueSync(args: IntegrationsIssueSyncArgs): Promise<number> {
        const { integration, accessToken } = args;
        const integrationId = integration.id;
        if (!integration.repoFullName) throw new IntegrationsProviderError({ kind: 'no_access', status: null, retryAfterSeconds: null });

        const since = integration.lastSyncedAt?.toISOString();
        $logger.debug({ integrationId, provider: integration.provider, repo: integration.repoFullName, since: since ?? 'full sync' }, '[integrations] syncIssues start');
        const existingMappings = await this.repository.fetchMappingsByIntegrationId(integrationId);
        const mappingsByIssueNumber = new Map(existingMappings.map((m) => [m.issueNumber, m]));

        const issueUrlPrefix = this.getIssueUrlPrefix(integration);

        // Backfill sourceUrl for existing tasks that don't have it yet
        if (existingMappings.length > 0) {
            await this.repository.backfillSourceUrls(integrationId, issueUrlPrefix).catch(logError);
        }

        const newItems: IntegrationNewIssueItem[] = [];
        const updatedTaskIds: number[] = [];

        if (integration.provider === 'github') {
            const issues = await fetchGitHubIssues(accessToken, integration.repoFullName, since);
            for (const issue of issues) {
                const existing = mappingsByIssueNumber.get(issue.number);
                if (existing) {
                    updatedTaskIds.push(existing.taskId);
                    const isClosed = issue.state === 'closed';
                    const targetState = isClosed ? 'closed' : 'open';
                    await this.repository.updateTaskComplete(existing.taskId, isClosed).catch(logError);
                    if (existing.issueState !== targetState) {
                        await this.repository.updateMappingState(existing.id, targetState).catch(logError);
                    }
                    await this.repository.updateTaskTitleAndNote(existing.taskId, issue.title, issue.body ?? null).catch(logError);
                    await this.repository.updateTaskSourceUrl(existing.taskId, `${GITHUB_BASE_URL}/${integration.repoFullName}/issues/${issue.number}`).catch(logError);
                    continue;
                }
                newItems.push({
                    goalId: integration.projectId,
                    description: issue.title,
                    integrationId,
                    issueNumber: issue.number,
                    issueState: issue.state === 'open' ? 'open' : 'closed',
                    note: issue.body ?? null,
                    complete: issue.state === 'closed',
                    sourceUrl: `${GITHUB_BASE_URL}/${integration.repoFullName}/issues/${issue.number}`,
                });
            }
        } else if (integration.provider === 'gitlab' && integration.repoExternalId) {
            const issues = await fetchGitLabIssues(accessToken, Number(integration.repoExternalId), since);
            for (const issue of issues) {
                const existing = mappingsByIssueNumber.get(issue.iid);
                if (existing) {
                    updatedTaskIds.push(existing.taskId);
                    const isClosed = issue.state === 'closed';
                    const targetState = isClosed ? 'closed' : 'open';
                    await this.repository.updateTaskComplete(existing.taskId, isClosed).catch(logError);
                    if (existing.issueState !== targetState) {
                        await this.repository.updateMappingState(existing.id, targetState).catch(logError);
                    }
                    await this.repository.updateTaskTitleAndNote(existing.taskId, issue.title, issue.description ?? null).catch(logError);
                    await this.repository.updateTaskSourceUrl(existing.taskId, `${GITLAB_BASE_URL}/${integration.repoFullName}/-/issues/${issue.iid}`).catch(logError);
                    continue;
                }
                const isClosed = issue.state === 'closed';
                newItems.push({
                    goalId: integration.projectId,
                    description: issue.title,
                    integrationId,
                    issueNumber: issue.iid,
                    issueState: isClosed ? 'closed' : 'open',
                    note: issue.description ?? null,
                    complete: isClosed,
                    sourceUrl: `${GITLAB_BASE_URL}/${integration.repoFullName}/-/issues/${issue.iid}`,
                });
            }
        } else if (integration.provider === 'gitea') {
            const issues = await fetchGiteaIssues({ accessToken, repoFullName: integration.repoFullName, since });
            for (const issue of issues) {
                const existing = mappingsByIssueNumber.get(issue.number);
                if (existing) {
                    updatedTaskIds.push(existing.taskId);
                    const isClosed = issue.state === 'closed';
                    const targetState = isClosed ? 'closed' : 'open';
                    await this.repository.updateTaskComplete(existing.taskId, isClosed).catch(logError);
                    if (existing.issueState !== targetState) {
                        await this.repository.updateMappingState(existing.id, targetState).catch(logError);
                    }
                    await this.repository.updateTaskTitleAndNote(existing.taskId, issue.title, issue.body ?? null).catch(logError);
                    await this.repository.updateTaskSourceUrl(existing.taskId, `${issueUrlPrefix}${issue.number}`).catch(logError);
                    continue;
                }
                const isClosed = issue.state === 'closed';
                newItems.push({
                    goalId: integration.projectId,
                    description: issue.title,
                    integrationId,
                    issueNumber: issue.number,
                    issueState: isClosed ? 'closed' : 'open',
                    note: issue.body ?? null,
                    complete: isClosed,
                    sourceUrl: `${issueUrlPrefix}${issue.number}`,
                });
            }
        }

        // Issues come newest-first from the API. Reversed, the oldest is inserted first (lower id) and the newest last,
        // so the list (ORDER BY id DESC) shows the newest first. The repository puts each next one higher on the
        // board, so the newest is on top there too.
        const { adoptedTaskIds, remaining } = await this.adoptExistingTasks(newItems);
        updatedTaskIds.push(...adoptedTaskIds);
        remaining.reverse();

        const created = await this.repository.createTasksAndMappingsBatch(remaining);
        await this.repository.updateLastSyncedAt(integrationId);

        this.emitTasksSynced({ goalId: integration.projectId, taskIds: updatedTaskIds, kind: 'updated' });
        if (created > 0) {
            const knownTaskIds = new Set([...existingMappings.map((m) => m.taskId), ...adoptedTaskIds]);
            const createdTaskIds = (await this.repository.fetchMappingsByIntegrationId(integrationId))
                .map((m) => m.taskId)
                .filter((taskId) => !knownTaskIds.has(taskId));
            this.emitTasksSynced({ goalId: integration.projectId, taskIds: createdTaskIds, kind: 'created' });
        }

        $logger.debug({ integrationId, created, updatedExisting: existingMappings.length, totalIssuesFetched: newItems.length + existingMappings.length }, '[integrations] syncIssues completed');
        return created;
    }

    /**
     * Completion of many tasks at once: only the tasks linked to an issue reach the provider, one after another.
     * Meant to run after the response is sent, so it never throws.
     */
    async syncTasksCompleteChanged(args: IntegrationsTasksCompleteArgs): Promise<void> {
        try {
            for (const taskId of await this.repository.fetchMappedTaskIds(args.taskIds)) {
                await this.onTaskCompleteChanged(taskId, args.complete).catch((error) => {
                    $logger.error(error, `[integrations] bulk completion sync failed for task ${taskId}`);
                });
            }
        } catch (error) {
            $logger.error(error, '[integrations] bulk completion sync failed');
        }
    }

    async onTaskCompleteChanged(taskId: number, complete: boolean): Promise<boolean> {
        const mapping = await this.repository.fetchMappingByTaskId(taskId);
        if (!mapping) return true;

        const { integration } = mapping;
        $logger.debug({ taskId, complete, provider: integration.provider, isActive: integration.isActive, issueNumber: mapping.issueNumber, issueState: mapping.issueState }, '[integrations] onTaskCompleteChanged');
        if (!integration.isActive || !this.hasCredentials(integration) || !integration.repoFullName) return true;

        const targetState = complete ? 'closed' : 'open';
        if (mapping.issueState === targetState) {
            $logger.debug({ taskId, targetState }, '[integrations] onTaskCompleteChanged: state already matches, skipping');
            return true;
        }

        const accessToken = await this.getAccessToken(integration);
        if (!accessToken) {
            $logger.error({ taskId, integrationId: integration.id, provider: integration.provider }, '[integrations] onTaskCompleteChanged: no access token');
            return false;
        }

        if (integration.provider === 'github') {
            await updateGitHubIssueState(accessToken, integration.repoFullName, mapping.issueNumber, targetState);
        } else if (integration.provider === 'gitlab' && integration.repoExternalId) {
            await updateGitLabIssueState(
                accessToken,
                Number(integration.repoExternalId),
                mapping.issueNumber,
                complete ? 'close' : 'reopen',
            );
        } else if (integration.provider === 'gitea') {
            await updateGiteaIssueState({
                accessToken,
                repoFullName: integration.repoFullName,
                issueNumber: mapping.issueNumber,
                state: targetState,
            });
        }

        await this.repository.updateMappingState(mapping.id, targetState);
        $logger.debug({ taskId, issueNumber: mapping.issueNumber, targetState }, '[integrations] onTaskCompleteChanged: issue state updated');
        return true;
    }

    private getIssueUrlPrefix(integration: IntegrationsSchemaTypeForSelect): string {
        if (integration.provider === 'gitlab') {
            return `${GITLAB_BASE_URL}/${integration.repoFullName}/-/issues/`;
        }
        const baseUrl = integration.provider === 'gitea' ? GITEA_BASE_URL : GITHUB_BASE_URL;
        return `${baseUrl}/${integration.repoFullName}/issues/`;
    }

    private async getAccessToken(integration: IntegrationsSchemaTypeForSelect): Promise<string | null> {
        return this.access.getAccessToken(integration);
    }
}
