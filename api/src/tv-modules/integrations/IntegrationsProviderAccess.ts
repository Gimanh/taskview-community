import type { CommentImportLinks } from '../comments/types';
import type { IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas';
import { $logger } from '../../modules/logget';
import { decrypt, encrypt } from '../../utils/crypto';
import { isValidRepoFullName } from './integrations.utils';
import { IntegrationsRepository } from './IntegrationsRepository';
import { forgetGitHubAppInstallationTokens, getGitHubAppInstallationToken } from './providers/github-app.provider';
import { GITHUB_BASE_URL } from './providers/github.provider';
import { GITEA_BASE_URL, refreshGiteaToken, verifyGiteaToken } from './providers/gitea.provider';
import { GITLAB_BASE_URL, refreshGitLabToken, verifyGitLabToken } from './providers/gitlab.provider';
import type { IntegrationProvider, IntegrationsCommentRefArgs, IntegrationsIssueRefArgs, IntegrationsRenewedAccess } from './types';

// Credentials of an integration and the provider links built from trusted parts: base URL env, the repository
// name stored in the database and integer ids. Nothing from a webhook payload ends up in a link
export class IntegrationsProviderAccess {
    private readonly repository = new IntegrationsRepository();
    requests = 0;

    hasCredentials(integration: IntegrationsSchemaTypeForSelect): boolean {
        return integration.authType === 'github_app' ? !!integration.installationId : !!integration.accessTokenEncrypted;
    }

    async getAccessToken(integration: IntegrationsSchemaTypeForSelect): Promise<string | null> {
        if (integration.authType === 'github_app') {
            if (!integration.installationId || !integration.repoExternalId) return null;
            try {
                return await getGitHubAppInstallationToken({
                    installationId: integration.installationId,
                    repositoryId: integration.repoExternalId,
                });
            } catch (err: any) {
                $logger.error({ integrationId: integration.id, status: err?.response?.status }, '[integrations] GitHub App installation token request failed');
                return null;
            }
        }

        if (!integration.accessTokenEncrypted) return null;
        const accessToken = decrypt(integration.accessTokenEncrypted);
        const hasExpiringToken = integration.provider === 'gitlab' || integration.provider === 'gitea';
        if (!hasExpiringToken || !integration.refreshTokenEncrypted) return accessToken;

        try {
            this.requests++;
            if (integration.provider === 'gitea') await verifyGiteaToken(accessToken);
            else await verifyGitLabToken(accessToken);
            return accessToken;
        } catch (err: any) {
            if (err?.response?.status !== 401) return accessToken;
            $logger.debug({ integrationId: integration.id, provider: integration.provider }, '[integrations] token expired (401), refreshing');
        }

        try {
            const refreshToken = decrypt(integration.refreshTokenEncrypted);
            this.requests++;
            const tokens = integration.provider === 'gitea' ? await refreshGiteaToken(refreshToken) : await refreshGitLabToken(refreshToken);
            await this.repository.updateTokens(integration.id, encrypt(tokens.accessToken), encrypt(tokens.refreshToken));
            $logger.debug({ integrationId: integration.id, provider: integration.provider }, '[integrations] token refreshed successfully');
            return tokens.accessToken;
        } catch (err: any) {
            $logger.error({ integrationId: integration.id, provider: integration.provider, status: err?.response?.status }, '[integrations] token refresh failed');
            return null;
        }
    }

    async renewAccessToken(integrationId: number): Promise<IntegrationsRenewedAccess | null> {
        const integration = await this.repository.fetchById(integrationId);
        if (!integration) return null;
        // A cached installation token would come back unchanged: the renewal asks GitHub for a fresh one
        if (integration.authType === 'github_app' && integration.installationId) forgetGitHubAppInstallationTokens(integration.installationId);
        const accessToken = await this.getAccessToken(integration);
        return accessToken ? { integration, accessToken } : null;
    }

    baseUrl(provider: string): string {
        if (provider === 'gitlab') return GITLAB_BASE_URL;
        if (provider === 'gitea') return GITEA_BASE_URL;
        return GITHUB_BASE_URL;
    }

    repoUrl(integration: IntegrationsSchemaTypeForSelect): string | null {
        const repoFullName = integration.repoFullName;
        if (!repoFullName || !isValidRepoFullName({ provider: integration.provider as IntegrationProvider, repoFullName })) return null;
        return `${this.baseUrl(integration.provider)}/${repoFullName}`;
    }

    issueUrl(args: IntegrationsIssueRefArgs): string | null {
        const repoUrl = this.repoUrl(args.integration);
        if (!repoUrl) return null;
        const issueNumber = Number(args.issueNumber);
        return args.integration.provider === 'gitlab' ? `${repoUrl}/-/issues/${issueNumber}` : `${repoUrl}/issues/${issueNumber}`;
    }

    commentUrl(args: IntegrationsCommentRefArgs): string | null {
        const issueUrl = this.issueUrl(args);
        if (!issueUrl || !/^\d{1,20}$/.test(args.commentId)) return null;
        return args.integration.provider === 'gitlab' ? `${issueUrl}#note_${args.commentId}` : `${issueUrl}#issuecomment-${args.commentId}`;
    }

    links(args: IntegrationsIssueRefArgs): CommentImportLinks | null {
        const issueUrl = this.issueUrl(args);
        const repoUrl = this.repoUrl(args.integration);
        if (!issueUrl || !repoUrl) return null;
        return { linkBase: issueUrl, projectLinkBase: args.integration.provider === 'gitlab' ? `${repoUrl}/` : null };
    }
}
