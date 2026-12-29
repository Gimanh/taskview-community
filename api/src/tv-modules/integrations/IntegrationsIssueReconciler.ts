import type { CommentProvider } from 'taskview-db-schemas';
import { $logger } from '../../modules/logget';
import { CommentsExternalRepository } from '../comments/CommentsExternalRepository';
import { CommentsImportManager } from '../comments/CommentsImportManager';
import { IntegrationsCommentOutbound } from './IntegrationsCommentOutbound';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsProviderComments } from './IntegrationsProviderComments';
import { IntegrationsProviderError } from './IntegrationsProviderError';
import type {
    IntegrationsReconcileArgs,
    IntegrationsReconcileConfirmArgs,
    IntegrationsReconcileConfirmed,
    IntegrationsReconcileListing,
    IntegrationsReconcileReason,
    IntegrationsReconcileResult,
    IntegrationsReconcileStepArgs,
    IntegrationsReconcileStop,
} from './types';

export class IntegrationsIssueReconciler {
    static readonly MAX_PAGES = 30;
    static readonly MAX_CONFIRMATIONS = 20;

    private readonly links = new IntegrationsProviderAccess();
    private readonly importer = new CommentsImportManager();
    private readonly comments = new CommentsExternalRepository();

    async reconcile(args: IntegrationsReconcileArgs): Promise<IntegrationsReconcileResult> {
        const { integration, mapping, budget } = args;
        const result: IntegrationsReconcileResult = {
            status: 'done',
            reason: null,
            imported: 0,
            updated: 0,
            deleted: 0,
            requests: 0,
            retryAfterSeconds: null,
            stopKind: null,
            tokenRejected: false,
        };
        const provider = integration.provider as CommentProvider;
        const links = this.links.links({ integration, issueNumber: mapping.issueNumber });
        if (!integration.isActive || !links) return { ...result, status: 'failed', reason: 'no_access', stopKind: 'no_access' };
        const access = new IntegrationsProviderAccess();
        const accessToken = args.accessToken ?? (await access.getAccessToken(integration));
        if (!accessToken) return { ...result, status: 'failed', reason: 'no_access', stopKind: 'no_access', requests: access.requests };

        const remote = new IntegrationsProviderComments({ integration, accessToken, issueNumber: mapping.issueNumber });
        const finish = (stop: IntegrationsReconcileStop | null): IntegrationsReconcileResult => {
            result.requests = remote.requests + access.requests;
            if (stop) {
                result.status = stop.status;
                result.reason = stop.reason;
                result.retryAfterSeconds = stop.retryAfterSeconds;
                result.stopKind = stop.kind;
                result.tokenRejected = stop.tokenRejected;
            }
            return result;
        };

        try {
            if (await remote.issueIsConfidential()) return finish(null);
        } catch (error) {
            return finish(this.stopFor(error));
        }

        const listing = await this.list({ provider: remote, budget });
        const visible = listing.comments.filter((comment) => !comment.hidden);
        let stop = listing.stop;
        let deletedIds: string[] = [];
        if (listing.complete && !stop) {
            const listed = new Set(visible.map((comment) => comment.id));
            const live = await this.comments.liveExternalIds({ taskId: mapping.taskId, provider });
            const candidates = [...live.imported, ...live.posted].filter((id) => !listed.has(id));
            const confirmed = await this.confirmDeletions({ provider: remote, budget, candidates });
            deletedIds = confirmed.deletedIds;
            stop = confirmed.stop;
        }

        const applied = await this.importer.applyBatch({
            goalId: integration.projectId,
            taskId: mapping.taskId,
            integrationId: integration.id,
            provider,
            baseUrl: this.links.baseUrl(provider),
            links,
            commentUrl: (commentId) => this.links.commentUrl({ integration, issueNumber: mapping.issueNumber, commentId }) ?? '',
            comments: visible.map((comment) => ({
                id: comment.id,
                markdown: comment.body,
                login: comment.login,
                avatarUrl: comment.avatarUrl,
                createdAt: comment.createdAt,
                updatedAt: comment.updatedAt,
            })),
            deletedIds,
        });
        result.imported = applied.imported;
        result.updated = applied.updated;
        result.deleted = applied.deleted;
        for (const commentId of applied.adoptedNeedingRun) await IntegrationsCommentOutbound.enqueue({ commentId });
        if (applied.capped && !stop) stop = IntegrationsIssueReconciler.partial('too_many_comments');
        return finish(stop);
    }

    // Page parameters only: a Link header is never followed, so the token never leaves the configured host
    private async list(args: IntegrationsReconcileStepArgs): Promise<IntegrationsReconcileListing> {
        const listing: IntegrationsReconcileListing = { comments: [], complete: false, stop: null };
        for (let page = 1; page <= IntegrationsIssueReconciler.MAX_PAGES; page++) {
            if (this.exhausted(args)) {
                listing.stop = IntegrationsIssueReconciler.partial('budget_exceeded');
                return listing;
            }
            try {
                const fetched = await args.provider.listPage(page);
                listing.comments.push(...fetched.comments);
                if (!args.provider.paged || fetched.size < IntegrationsProviderComments.PAGE_SIZE) {
                    listing.complete = true;
                    return listing;
                }
            } catch (error) {
                listing.stop = this.stopFor(error);
                return listing;
            }
        }
        listing.stop = IntegrationsIssueReconciler.partial('too_many_comments');
        return listing;
    }

    // A comment missing from a listing is removed only when the provider confirms it is gone
    private async confirmDeletions(args: IntegrationsReconcileConfirmArgs): Promise<IntegrationsReconcileConfirmed> {
        const confirmed: IntegrationsReconcileConfirmed = { deletedIds: [], stop: null };
        for (const commentId of args.candidates.slice(0, IntegrationsIssueReconciler.MAX_CONFIRMATIONS)) {
            if (this.exhausted(args)) {
                confirmed.stop = IntegrationsIssueReconciler.partial('budget_exceeded');
                break;
            }
            try {
                const current = await args.provider.get(commentId);
                if (current === null || current.hidden) confirmed.deletedIds.push(commentId);
            } catch (error) {
                const stop = this.stopFor(error);
                confirmed.stop = { ...stop, status: 'partial' };
                break;
            }
        }
        return confirmed;
    }

    private exhausted(args: IntegrationsReconcileStepArgs): boolean {
        return Date.now() >= args.budget.deadline || args.provider.requests >= args.budget.maxRequests;
    }

    private stopFor(error: unknown): IntegrationsReconcileStop {
        const failure = IntegrationsProviderError.from(error);
        $logger.warn({ kind: failure.kind, status: failure.status }, '[integrations] comment reconcile stopped by the provider');
        const base = { kind: failure.kind, tokenRejected: failure.status === 401, retryAfterSeconds: null };
        if (failure.kind === 'rate_limited') return { ...base, status: 'partial', reason: 'rate_limited', retryAfterSeconds: failure.retryAfterSeconds };
        if (failure.kind === 'no_access' || failure.kind === 'not_found') return { ...base, status: 'failed', reason: 'no_access' };
        return { ...base, status: 'failed', reason: 'provider_error' };
    }

    private static partial(reason: IntegrationsReconcileReason): IntegrationsReconcileStop {
        return { status: 'partial', reason, retryAfterSeconds: null, kind: null, tokenRejected: false };
    }
}
