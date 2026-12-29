import { type } from 'arktype';
import type { Request, Response } from 'express';
import { logError } from '../../utils/api';
import { $logger } from '../../modules/logget';
import { isValidRepoFullName } from './integrations.utils';
import AuthController from '../auth/AuthController';
import { AppUser } from '../../core/AppUser';
import { GoalPermissions } from '../../types/auth.types';
import { randomToken } from '../oauth/oauth.utils';
import { verifyGitHubWebhookSignature, GITHUB_BASE_URL } from './providers/github.provider';
import { getGitHubAppWebhookSecret, isGitHubAppConfigured } from './providers/github-app.provider';
import { verifyGitLabWebhookToken, GITLAB_BASE_URL } from './providers/gitlab.provider';
import { verifyGiteaWebhookSignature, GITEA_BASE_URL } from './providers/gitea.provider';
import { IntegrationsWebhookComments } from './IntegrationsWebhookComments';
import {
    INTEGRATIONS_OAUTH_NONCE_COOKIE,
    INTEGRATIONS_OAUTH_NONCE_PATH,
    INTEGRATIONS_OAUTH_STATE_TTL_SECONDS,
    IntegrationAuthTypeArkType,
    IntegrationProviderArkType,
    type AppUserFromIdArgs,
    type IntegrationIssueAction,
    type IntegrationsSwitchResult,
    type CanManageIntegrationsArgs,
    IntegrationsArkTypeAdd,
    IntegrationsArkTypeCommentSettings,
    IntegrationsArkTypeSync,
    IntegrationsArkTypeDelete,
    IntegrationsArkTypeFetch,
    IntegrationsArkTypeSelectRepo,
    IntegrationsArkTypeToggle,
} from './types';

// The cookie must survive the top-level redirect back from the provider, hence
// SameSite=Lax rather than Strict; it is never needed outside the two OAuth routes.
const NONCE_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: INTEGRATIONS_OAUTH_NONCE_PATH,
};

const ISSUE_ACTIONS: IntegrationIssueAction[] = ['opened', 'edited', 'closed', 'reopened'];

const GITHUB_EVENTS = ['issues', 'issue_comment', 'ping'];
const GITEA_EVENTS = ['issues', 'issue_comment'];
const GITLAB_KINDS = ['issue', 'note'];

const GITLAB_ISSUE_ACTIONS: Record<string, IntegrationIssueAction> = {
    open: 'opened',
    update: 'edited',
    close: 'closed',
    reopen: 'reopened',
};

const SWITCH_RESULT_QUERY: Record<IntegrationsSwitchResult, string> = {
    switched: 'switched',
    app_not_installed: 'switch-not-installed',
    not_switchable: 'switch-failed',
};

export default class IntegrationsController {
    createIntegration = async (req: Request, res: Response) => {
        const out = IntegrationsArkTypeAdd(req.body);
        if (out instanceof type.errors) {
            return res.status(400).send(out.summary);
        }
        if (!isValidRepoFullName({ provider: out.provider, repoFullName: out.repoFullName })) {
            return res.status(400).send('repoFullName must be in the owner/repository form');
        }
        const result = await req.appUser.integrationsManager.create(out).catch(logError);
        return res.tvJson(result ?? null);
    };

    deleteIntegration = async (req: Request, res: Response) => {
        const out = IntegrationsArkTypeDelete(req.body);
        if (out instanceof type.errors) {
            return res.status(400).send(out.summary);
        }
        const result = await req.appUser.integrationsManager.delete(out).catch(logError);
        return res.tvJson(!!result);
    };

    toggleIntegration = async (req: Request, res: Response) => {
        const out = IntegrationsArkTypeToggle(req.body);
        if (out instanceof type.errors) {
            return res.status(400).send(out.summary);
        }
        const result = await req.appUser.integrationsManager.toggle(out).catch(logError);
        return res.tvJson(result ?? null);
    };

    fetchIntegrations = async (req: Request, res: Response) => {
        const out = IntegrationsArkTypeFetch(req.query);
        if (out instanceof type.errors) {
            return res.status(400).send(out.summary);
        }
        const result = await req.appUser.integrationsManager.fetch(out).catch(logError);
        return res.tvJson(result ?? []);
    };

    initiateOAuth = async (req: Request, res: Response) => {
        try {
            const token = req.query.token as string;
            if (!token) {
                return res.status(401).send('token is required');
            }
            const userPayload = await AuthController.validateTokens({ token, type: 'access' });
            if (!userPayload?.userData?.id) {
                return res.status(401).send('Invalid token');
            }

            const provider = IntegrationProviderArkType(req.params.provider);
            if (provider instanceof type.errors) {
                return res.status(400).send(provider.summary);
            }
            const authType = IntegrationAuthTypeArkType(req.query.authType ?? 'oauth');
            if (authType instanceof type.errors) {
                return res.status(400).send(authType.summary);
            }
            if (authType === 'github_app' && (provider !== 'github' || !isGitHubAppConfigured())) {
                return res.status(400).send('GitHub App integration is not configured');
            }
            const projectId = Number(req.query.projectId);
            if (!projectId || isNaN(projectId)) {
                return res.status(400).send('projectId is required');
            }

            const initiator = new AppUser(userPayload);
            if (!(await this.canManageIntegrations({ user: initiator, projectId }))) {
                return res.status(403).end();
            }

            let switchIntegrationId: number | undefined;
            if (req.query.integrationId !== undefined) {
                switchIntegrationId = Number(req.query.integrationId);
                const switchable = authType === 'github_app'
                    && Number.isInteger(switchIntegrationId)
                    && await req.appUser.integrationsManager.canSwitchToGitHubApp({ integrationId: switchIntegrationId, projectId });
                if (!switchable) {
                    return res.status(400).send('This integration can not be switched to the GitHub App');
                }
            }

            const nonce = randomToken();
            res.cookie(INTEGRATIONS_OAUTH_NONCE_COOKIE, nonce, {
                ...NONCE_COOKIE_OPTIONS,
                maxAge: INTEGRATIONS_OAUTH_STATE_TTL_SECONDS * 1000,
            });
            const url = req.appUser.integrationsManager.getOAuthUrl({
                provider,
                projectId,
                userId: userPayload.userData.id,
                nonce,
                authType,
                switchIntegrationId,
            });
            return res.redirect(url);
        } catch (err: any) {
            logError(err);
            return res.status(500).send('Failed to initiate OAuth');
        }
    };

    handleOAuthCallback = async (req: Request, res: Response) => {
        try {
            const provider = IntegrationProviderArkType(req.params.provider);
            if (provider instanceof type.errors) {
                return res.redirect(`${process.env.APP_URL}?oauth=error`);
            }
            const code = req.query.code as string;
            const state = req.query.state as string;

            const nonce = req.cookies?.[INTEGRATIONS_OAUTH_NONCE_COOKIE] as string | undefined;
            res.clearCookie(INTEGRATIONS_OAUTH_NONCE_COOKIE, NONCE_COOKIE_OPTIONS);

            if (!code || !state) {
                return res.redirect(`${process.env.APP_URL}?oauth=error`);
            }

            const payload = req.appUser.integrationsManager.verifyOAuthState({ provider, state, nonce });

            const initiator = await this.appUserFromId({ req, userId: payload.userId });
            if (!initiator || !(await this.canManageIntegrations({ user: initiator, projectId: payload.projectId }))) {
                return res.redirect(`${process.env.APP_URL}?oauth=error`);
            }

            if (payload.switchIntegrationId !== undefined) {
                const switched = await req.appUser.integrationsManager.completeSwitchCallback({ code, payload });
                return res.redirect(
                    `${process.env.APP_URL}/${switched.orgSlug}/${switched.projectId}/integrations?oauth=${SWITCH_RESULT_QUERY[switched.result]}`,
                );
            }

            const { projectId, orgSlug } = await req.appUser.integrationsManager.completeOAuthCallback({ provider, code, payload });
            return res.redirect(`${process.env.APP_URL}/${orgSlug}/${projectId}/integrations?oauth=success`);
        } catch (err: any) {
            $logger.error(
                {
                    provider: req.params.provider,
                    errorMessage: err?.message,
                    responseStatus: err?.response?.status,
                    responseData: err?.response?.data,
                    stack: err?.stack,
                },
                '[integrations] OAuth callback failed',
            );
            return res.redirect(`${process.env.APP_URL}?oauth=error`);
        }
    };

    private toIssueAction(action: unknown): IntegrationIssueAction | null {
        return ISSUE_ACTIONS.includes(action as IntegrationIssueAction) ? (action as IntegrationIssueAction) : null;
    }

    private async canManageIntegrations(args: CanManageIntegrationsArgs): Promise<boolean> {
        const checker = await args.user.permissionsFetcher.getCheckerForGoal(args.projectId);
        return checker.hasPermissions(GoalPermissions.INTEGRATIONS_CAN_MANAGE);
    }

    private async appUserFromId(args: AppUserFromIdArgs): Promise<AppUser | null> {
        const userData = await args.req.appUser.authManager.repository.fetchUserById(args.userId);
        if (!userData || userData.block !== 0) return null;
        const user = new AppUser({ id: 0, userData: { id: userData.id, login: userData.login, email: userData.email } });
        user.setUserDataFromDb(userData);
        return user;
    }

    fetchRepos = async (req: Request, res: Response) => {
        try {
            const integrationId = Number(req.query.integrationId);
            if (!integrationId || isNaN(integrationId)) {
                return res.status(400).send('integrationId is required');
            }
            const repos = await req.appUser.integrationsManager.fetchRepos(integrationId);
            return res.tvJson(repos);
        } catch (err) {
            logError(err);
            return res.tvJson([]);
        }
    };

    selectRepo = async (req: Request, res: Response) => {
        const out = IntegrationsArkTypeSelectRepo(req.body);
        if (out instanceof type.errors) {
            return res.status(400).send(out.summary);
        }
        const result = await req.appUser.integrationsManager.selectRepo(out).catch(logError);
        return res.tvJson(result ?? null);
    };

    syncIntegration = async (req: Request, res: Response) => {
        try {
            const out = IntegrationsArkTypeSync(req.body ?? {});
            if (out instanceof type.errors) {
                return res.status(400).send('integrationId is required');
            }
            const result = await req.appUser.integrationsManager.sync(out.integrationId);
            if (!result.ok) return res.status(result.status).send(result.message);
            return res.tvJson(result.data);
        } catch (err) {
            logError(err);
            return res.status(500).send('Sync failed');
        }
    };

    updateCommentSettings = async (req: Request, res: Response) => {
        try {
            const out = IntegrationsArkTypeCommentSettings(req.body ?? {});
            if (out instanceof type.errors) {
                return res.status(400).send(out.summary);
            }
            if (out.sendComments === undefined && out.composerDefaultOn === undefined) {
                return res.status(400).send('Pass sendComments or composerDefaultOn');
            }
            const result = await req.appUser.integrationsManager.updateCommentSettings({
                integrationId: out.integrationId,
                sendComments: out.sendComments,
                composerDefaultOn: out.composerDefaultOn,
            });
            if (!result.ok) return res.status(result.status).send(result.message);
            return res.tvJson(result.data);
        } catch (err) {
            logError(err);
            return res.status(500).send('Could not update the comment settings');
        }
    };

    handleGitHubWebhook = async (req: Request, res: Response) => {
        try {
            const signature = req.headers['x-hub-signature-256'] as string;
            const event = req.headers['x-github-event'] as string;

            if (!signature) {
                return res.status(401).send('Missing signature');
            }

            if (!GITHUB_EVENTS.includes(event)) {
                return res.status(200).send('OK');
            }

            const repoFullName = req.body?.repository?.full_name;
            if (!repoFullName) {
                return res.status(400).send('Missing repository');
            }

            const manager = req.appUser.integrationsManager;
            const candidates = manager.webhookCandidates({
                candidates: await manager.repository.fetchAllActiveByRepoFullName(repoFullName),
                provider: 'github',
            });
            if (candidates.length === 0) {
                return res.status(404).send('Integration not found');
            }

            const rawBody = (req as any).rawBody as Buffer;
            const integrations = rawBody
                ? manager.verifiedWebhookIntegrations({
                    integrations: candidates,
                    verify: (secret) => verifyGitHubWebhookSignature(rawBody, signature, secret),
                })
                : [];
            if (integrations.length === 0) {
                return res.status(401).send('Invalid signature');
            }

            if (event !== 'issues') {
                const commentEvent = event === 'issue_comment' ? IntegrationsWebhookComments.fromGitHub(req.body) : null;
                if (commentEvent) await manager.applyCommentEvent({ integrations, event: commentEvent });
                return res.status(200).send('OK');
            }

            const issue = req.body.issue;
            if (!issue) {
                return res.status(200).send('OK');
            }

            await req.appUser.integrationsManager.applyIssueEvent({
                integrations,
                action: this.toIssueAction(req.body.action),
                sourceUrl: `${GITHUB_BASE_URL}/${repoFullName}/issues/${issue.number}`,
                issue: {
                    number: issue.number as number,
                    title: issue.title as string,
                    body: (issue.body as string) || null,
                },
            });

            return res.status(200).send('OK');
        } catch (err) {
            logError(err);
            return res.status(500).send('Webhook processing failed');
        }
    };

    handleGitHubAppWebhook = async (req: Request, res: Response) => {
        try {
            const secret = getGitHubAppWebhookSecret();
            if (!secret) {
                return res.status(404).send('GitHub App integration is not configured');
            }

            const signature = req.headers['x-hub-signature-256'] as string;
            if (!signature) {
                return res.status(401).send('Missing signature');
            }
            const rawBody = (req as any).rawBody as Buffer;
            if (!rawBody || !verifyGitHubWebhookSignature(rawBody, signature, secret)) {
                return res.status(401).send('Invalid signature');
            }

            const event = req.headers['x-github-event'] as string;
            const action = req.body?.action as string;
            const installationId = req.body?.installation?.id;
            if (!installationId) {
                return res.status(200).send('OK');
            }
            const manager = req.appUser.integrationsManager;

            if (event === 'installation') {
                if (action === 'deleted' || action === 'suspend') {
                    await manager.onGitHubAppInstallationRemoved(String(installationId));
                }
                return res.status(200).send('OK');
            }

            if (event === 'installation_repositories') {
                const removed = Array.isArray(req.body.repositories_removed) ? req.body.repositories_removed : [];
                if (action === 'removed' && removed.length > 0) {
                    await manager.onGitHubAppRepositoriesRemoved({
                        installationId: String(installationId),
                        repoExternalIds: removed.map((r: { id: number }) => String(r.id)),
                    });
                }
                return res.status(200).send('OK');
            }

            const issue = req.body.issue;
            const repository = req.body.repository;
            if ((event !== 'issues' && event !== 'issue_comment') || !issue || !repository?.id || !repository?.full_name) {
                return res.status(200).send('OK');
            }

            const integrations = await manager.repository.fetchActiveGitHubAppByRepo({
                installationId: String(installationId),
                repoExternalId: String(repository.id),
            });
            if (event === 'issue_comment') {
                const commentEvent = IntegrationsWebhookComments.fromGitHub(req.body);
                if (commentEvent && integrations.length > 0) {
                    await manager.applyCommentEvent({ integrations, event: commentEvent });
                    await manager.markAppCommentEventsSubscribed(integrations);
                }
                return res.status(200).send('OK');
            }
            await manager.applyIssueEvent({
                integrations,
                action: this.toIssueAction(action),
                sourceUrl: `${GITHUB_BASE_URL}/${repository.full_name}/issues/${issue.number}`,
                issue: {
                    number: issue.number as number,
                    title: issue.title as string,
                    body: (issue.body as string) || null,
                },
            });

            return res.status(200).send('OK');
        } catch (err) {
            logError(err);
            return res.status(500).send('Webhook processing failed');
        }
    };

    fetchConfig = async (req: Request, res: Response) => {
        return res.tvJson(req.appUser.integrationsManager.getConfig());
    };

    handleGiteaWebhook = async (req: Request, res: Response) => {
        try {
            const signature = req.headers['x-gitea-signature'] as string;
            const event = req.headers['x-gitea-event'] as string;

            if (!signature) {
                return res.status(401).send('Missing signature');
            }

            if (!GITEA_EVENTS.includes(event)) {
                return res.status(200).send('OK');
            }

            const repoFullName = req.body?.repository?.full_name;
            if (!repoFullName) {
                return res.status(400).send('Missing repository');
            }

            const manager = req.appUser.integrationsManager;
            const candidates = manager.webhookCandidates({
                candidates: await manager.repository.fetchAllActiveByRepoFullName(repoFullName),
                provider: 'gitea',
            });
            if (candidates.length === 0) {
                return res.status(404).send('Integration not found');
            }

            const rawBody = (req as any).rawBody as Buffer;
            const integrations = rawBody
                ? manager.verifiedWebhookIntegrations({
                    integrations: candidates,
                    verify: (secret) => verifyGiteaWebhookSignature({ rawBody, signature, secret }),
                })
                : [];
            if (integrations.length === 0) {
                return res.status(401).send('Invalid signature');
            }

            if (event === 'issue_comment') {
                const commentEvent = IntegrationsWebhookComments.fromGitea(req.body);
                if (commentEvent) await manager.applyCommentEvent({ integrations, event: commentEvent });
                return res.status(200).send('OK');
            }

            const issue = req.body.issue;
            if (!issue) {
                return res.status(200).send('OK');
            }

            await req.appUser.integrationsManager.applyIssueEvent({
                integrations,
                action: this.toIssueAction(req.body.action),
                sourceUrl: `${GITEA_BASE_URL}/${repoFullName}/issues/${issue.number}`,
                issue: {
                    number: issue.number as number,
                    title: issue.title as string,
                    body: (issue.body as string) || null,
                },
            });

            return res.status(200).send('OK');
        } catch (err) {
            logError(err);
            return res.status(500).send('Webhook processing failed');
        }
    };

    handleGitLabWebhook = async (req: Request, res: Response) => {
        try {
            const token = req.headers['x-gitlab-token'] as string;

            if (!token) {
                return res.status(401).send('Missing token');
            }

            if (!GITLAB_KINDS.includes(req.body?.object_kind)) {
                return res.status(200).send('OK');
            }

            const projectId = String(req.body?.project?.id);
            if (!projectId) {
                return res.status(400).send('Missing project');
            }

            const manager = req.appUser.integrationsManager;
            const candidates = manager.webhookCandidates({
                candidates: await manager.repository.fetchAllActiveByRepoExternalId(projectId),
                provider: 'gitlab',
            });
            if (candidates.length === 0) {
                return res.status(404).send('Integration not found');
            }

            const integrations = manager.verifiedWebhookIntegrations({
                integrations: candidates,
                verify: (secret) => verifyGitLabWebhookToken(token, secret),
            });
            if (integrations.length === 0) {
                return res.status(401).send('Invalid token');
            }

            if (req.body.object_kind === 'note') {
                const commentEvent = IntegrationsWebhookComments.fromGitLab(req.body);
                if (commentEvent) await manager.applyCommentEvent({ integrations, event: commentEvent });
                return res.status(200).send('OK');
            }

            const attrs = req.body.object_attributes;
            if (!attrs) {
                return res.status(200).send('OK');
            }

            await req.appUser.integrationsManager.applyIssueEvent({
                integrations,
                action: GITLAB_ISSUE_ACTIONS[attrs.action as string] ?? null,
                sourceUrl: `${GITLAB_BASE_URL}/${req.body?.project?.path_with_namespace}/-/issues/${attrs.iid}`,
                issue: {
                    number: attrs.iid as number,
                    title: attrs.title as string,
                    body: (attrs.description as string) || null,
                },
            });

            return res.status(200).send('OK');
        } catch (err) {
            logError(err);
            return res.status(500).send('Webhook processing failed');
        }
    };
}
