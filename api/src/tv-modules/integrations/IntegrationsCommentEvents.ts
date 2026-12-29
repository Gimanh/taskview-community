import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas';
import { $logger } from '../../modules/logget';
import { decrypt } from '../../utils/crypto';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsRepository } from './IntegrationsRepository';
import { fetchGitHubAppInstallationEvents } from './providers/github-app.provider';
import { fetchGitHubWebhook, updateGitHubWebhookEvents } from './providers/github.provider';
import { updateGiteaWebhookEvents } from './providers/gitea.provider';
import { fetchGitLabWebhook, updateGitLabWebhookEvents } from './providers/gitlab.provider';
import type { IntegrationCommentEvents, IntegrationsCommentEventsEnsureArgs } from './types';

export class IntegrationsCommentEvents {
    private static readonly FIRST_RECONCILE_INTERVAL_MS = 10 * 60 * 1000;
    private static readonly FAILED_STATUSES = [403, 404, 422];
    private static readonly SUBSCRIBED_EVENT = 'issue_comment';
    private static readonly lastFirstAttempt = new Map<number, number>();

    private readonly repository = new IntegrationsRepository();
    private readonly access = new IntegrationsProviderAccess();

    async ensure(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        await this.ensureWith({ integration, accessToken: null });
    }

    async ensureWith(args: IntegrationsCommentEventsEnsureArgs): Promise<void> {
        const { integration } = args;
        if (integration.authType === 'github_app') {
            await this.detectAppEvents(integration);
            return;
        }
        if (integration.commentEvents === null || integration.commentEvents === 'failed') await this.upgradeHook(args);
    }

    async ensureOnFirstReconcile(args: IntegrationsCommentEventsEnsureArgs): Promise<void> {
        const { integration } = args;
        if (integration.commentEvents !== null) return;
        const now = Date.now();
        const last = IntegrationsCommentEvents.lastFirstAttempt.get(integration.id) ?? 0;
        if (now - last < IntegrationsCommentEvents.FIRST_RECONCILE_INTERVAL_MS) return;
        IntegrationsCommentEvents.lastFirstAttempt.set(integration.id, now);
        if (integration.authType === 'github_app') await this.detectAppEvents(integration);
        else await this.upgradeHook(args);
    }

    async markSubscribed(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        if (integration.commentEvents === 'subscribed') return;
        await this.repository.updateCommentEvents({ integrationId: integration.id, commentEvents: 'subscribed' });
    }

    private async detectAppEvents(integration: IntegrationsSchemaTypeForSelect): Promise<void> {
        if (!integration.installationId) return;
        try {
            const events = await fetchGitHubAppInstallationEvents(integration.installationId);
            if (events === null) return;
            const commentEvents: IntegrationCommentEvents = events.includes(IntegrationsCommentEvents.SUBSCRIBED_EVENT) ? 'subscribed' : 'missing';
            if (commentEvents !== integration.commentEvents) await this.repository.updateCommentEvents({ integrationId: integration.id, commentEvents });
        } catch (err: any) {
            $logger.warn({ integrationId: integration.id, status: err?.response?.status }, '[integrations] GitHub App events could not be read');
        }
    }

    private async upgradeHook(args: IntegrationsCommentEventsEnsureArgs): Promise<void> {
        const { integration } = args;
        const { webhookId, repoFullName } = integration;
        if (integration.authType !== 'oauth' || !webhookId || !repoFullName || !integration.webhookSecretEncrypted || !integration.accessTokenEncrypted) return;
        try {
            const accessToken = args.accessToken ?? (await this.access.getAccessToken(integration));
            if (!accessToken) return;
            const secret = decrypt(integration.webhookSecretEncrypted);

            if (integration.provider === 'github') {
                const hook = await fetchGitHubWebhook({ accessToken, repoFullName, webhookId });
                const url = hook.config?.url;
                if (!url) return;
                await updateGitHubWebhookEvents({ accessToken, repoFullName, webhookId, url, secret });
            } else if (integration.provider === 'gitlab') {
                const projectId = Number(integration.repoExternalId);
                if (!Number.isSafeInteger(projectId) || projectId <= 0) return;
                const hook = await fetchGitLabWebhook({ accessToken, projectId, webhookId });
                if (!hook.url) return;
                await updateGitLabWebhookEvents({ accessToken, projectId, webhookId, url: hook.url, token: secret });
            } else if (integration.provider === 'gitea') {
                await updateGiteaWebhookEvents({ accessToken, repoFullName, webhookId });
            } else {
                return;
            }
            await this.repository.updateCommentEvents({ integrationId: integration.id, commentEvents: 'subscribed' });
        } catch (err: any) {
            const status = err?.response?.status;
            $logger.warn({ integrationId: integration.id, provider: integration.provider, status }, '[integrations] webhook could not be updated for comment events');
            if (IntegrationsCommentEvents.FAILED_STATUSES.includes(status)) {
                await this.repository.updateCommentEvents({ integrationId: integration.id, commentEvents: 'failed' });
            }
        }
    }
}
