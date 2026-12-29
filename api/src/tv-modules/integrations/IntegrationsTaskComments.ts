import type { CommentProvider } from 'taskview-db-schemas';
import { $logger } from '../../modules/logget';
import { CommentPublicName } from '../comments/CommentPublicName';
import { CommentsExternalRepository } from '../comments/CommentsExternalRepository';
import { IntegrationsCommentEvents } from './IntegrationsCommentEvents';
import { IntegrationsIssueReconciler } from './IntegrationsIssueReconciler';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsRepository } from './IntegrationsRepository';
import type {
    IntegrationsBackgroundReconcileArgs,
    IntegrationsDescribeArgs,
    IntegrationsMappedTask,
    IntegrationsReconcileResult,
    IntegrationsTaskCommentsExternal,
    IntegrationsTaskSyncArgs,
    IntegrationsTaskSyncOutcome,
} from './types';

export class IntegrationsTaskComments {
    static readonly OPEN_BUDGET_MS = 60_000;
    static readonly BUTTON_BUDGET_MS = 25_000;
    static readonly MAX_REQUESTS = 300;
    static readonly BUTTON_MAX_REQUESTS = 100;
    static readonly BUTTON_PRESSES_PER_MINUTE = 10;

    private readonly repository = new IntegrationsRepository();
    private readonly access = new IntegrationsProviderAccess();
    private readonly reconciler = new IntegrationsIssueReconciler();
    private readonly events = new IntegrationsCommentEvents();
    private readonly comments = new CommentsExternalRepository();

    async describe(args: IntegrationsDescribeArgs): Promise<IntegrationsTaskCommentsExternal | null> {
        const mapped = await this.repository.fetchMappedTask(args.taskId);
        if (!mapped) return null;
        const { integration, mapping } = mapped;
        const issueUrl = this.access.issueUrl({ integration, issueNumber: mapping.issueNumber });
        const canSync = issueUrl !== null && this.canSync(mapped);
        let syncedAt = mapping.commentsSyncedAt;
        let reconcile: IntegrationsTaskCommentsExternal['reconcile'] = 'unavailable';
        if (canSync) {
            const claimed = await this.repository.claimReconcile({ mappingId: mapping.id, kind: 'open' });
            if (claimed) {
                syncedAt = claimed;
                reconcile = 'started';
                void this.background({ mapped, budget: { deadline: Date.now() + IntegrationsTaskComments.OPEN_BUDGET_MS, maxRequests: IntegrationsTaskComments.MAX_REQUESTS } })
                    .catch((error) => $logger.error({ taskId: args.taskId, kind: (error as Error)?.name }, '[integrations] comment reconcile on open failed'));
            } else {
                reconcile = 'throttled';
            }
        }

        const enabled = integration.commentsOutboundEnabled;
        return {
            provider: integration.provider as CommentProvider,
            issueUrl: issueUrl ?? '',
            syncedAt: syncedAt?.toISOString() ?? null,
            canSync,
            sending: {
                enabled,
                defaultOn: integration.commentsOutboundDefaultOn,
                repoPublic: integration.repoVisibility !== 'private',
                canPost: enabled && this.canSync(mapped) && args.viewer.canAdd && args.viewer.canPostExternal,
                postAs: CommentPublicName.of({ login: args.viewer.login }),
            },
            reconcile,
        };
    }

    async sync(args: IntegrationsTaskSyncArgs): Promise<IntegrationsTaskSyncOutcome> {
        const mapped = await this.repository.fetchMappedTask(args.taskId);
        if (!mapped) return { ok: false, code: 'not_linked' };
        if (!mapped.integration.isActive) return { ok: false, code: 'integration_off' };
        const press = await this.comments.recordSyncPress({ userId: args.userId, perMinute: IntegrationsTaskComments.BUTTON_PRESSES_PER_MINUTE });
        if (!press.ok) return { ok: false, code: 'throttled', retryAfterSeconds: press.retryAfterSeconds };

        const claimed = await this.repository.claimReconcile({ mappingId: mapped.mapping.id, kind: 'manual' });
        if (!claimed) {
            const retry = await this.repository.manualRetry(mapped.mapping.id);
            if (!retry.leaseBusy) return { ok: false, code: 'throttled', retryAfterSeconds: retry.retryAfterSeconds };
            return {
                ok: true,
                data: {
                    status: 'in_progress',
                    reason: null,
                    imported: 0,
                    updated: 0,
                    deleted: 0,
                    syncedAt: (mapped.mapping.commentsSyncedAt ?? new Date()).toISOString(),
                },
            };
        }

        try {
            const result = await this.firstReconcile({
                mapped,
                budget: { deadline: Date.now() + IntegrationsTaskComments.BUTTON_BUDGET_MS, maxRequests: IntegrationsTaskComments.BUTTON_MAX_REQUESTS },
            });
            return {
                ok: true,
                data: {
                    status: result.status,
                    reason: result.reason,
                    imported: result.imported,
                    updated: result.updated,
                    deleted: result.deleted,
                    syncedAt: claimed.toISOString(),
                },
            };
        } finally {
            await this.repository.releaseReconcile(mapped.mapping.id);
        }
    }

    private async firstReconcile(args: IntegrationsBackgroundReconcileArgs): Promise<IntegrationsReconcileResult> {
        const { integration, mapping } = args.mapped;
        const access = new IntegrationsProviderAccess();
        const accessToken = await access.getAccessToken(integration);
        await this.events.ensureOnFirstReconcile({ integration, accessToken });
        const result = await this.reconciler.reconcile({
            integration,
            mapping,
            accessToken: accessToken ?? undefined,
            budget: { deadline: args.budget.deadline, maxRequests: Math.max(0, args.budget.maxRequests - access.requests) },
        });
        return { ...result, requests: result.requests + access.requests };
    }

    private canSync(mapped: IntegrationsMappedTask): boolean {
        return mapped.integration.isActive && !!mapped.integration.repoFullName && this.access.hasCredentials(mapped.integration);
    }

    private async background(args: IntegrationsBackgroundReconcileArgs): Promise<void> {
        try {
            await this.firstReconcile(args);
        } finally {
            await this.repository.releaseReconcile(args.mapped.mapping.id);
        }
    }
}
