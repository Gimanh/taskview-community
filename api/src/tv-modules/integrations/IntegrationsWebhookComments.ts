import type { CommentProvider } from 'taskview-db-schemas';
import { CommentsImportManager } from '../comments/CommentsImportManager';
import { IntegrationsCommentOutbound } from './IntegrationsCommentOutbound';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsProviderComments } from './IntegrationsProviderComments';
import { IntegrationsRepository } from './IntegrationsRepository';
import type { IntegrationsApplyCommentEventArgs, IntegrationsApplyToIntegrationArgs, IntegrationsCommentEvent } from './types';

// Comment events of the provider webhooks, after their signature or token was verified. Only issue comments
// count; each verified integration writes only to the task its own mapping names
export class IntegrationsWebhookComments {
    private static readonly ACTIONS: IntegrationsCommentEvent['action'][] = ['created', 'edited', 'deleted'];
    private static readonly GITLAB_ACTIONS: Record<string, IntegrationsCommentEvent['action']> = { create: 'created', update: 'edited' };

    private readonly repository = new IntegrationsRepository();
    private readonly access = new IntegrationsProviderAccess();
    private readonly importer = new CommentsImportManager();

    // GitHub and the GitHub App; pull request comments arrive through the same event and are left out
    static fromGitHub(payload: unknown): IntegrationsCommentEvent | null {
        const body = IntegrationsWebhookComments.record(payload);
        if (!body || IntegrationsWebhookComments.record(body.issue)?.pull_request) return null;
        return IntegrationsWebhookComments.fromIssueComment(body);
    }

    static fromGitea(payload: unknown): IntegrationsCommentEvent | null {
        const body = IntegrationsWebhookComments.record(payload);
        if (!body || body.is_pull === true || IntegrationsWebhookComments.record(body.issue)?.pull_request) return null;
        return IntegrationsWebhookComments.fromIssueComment(body);
    }

    // Notes on issues only; system, internal and confidential notes and confidential issues stay out.
    static fromGitLab(payload: unknown): IntegrationsCommentEvent | null {
        const body = IntegrationsWebhookComments.record(payload);
        if (!body || body.object_kind !== 'note' || body.event_type === 'confidential_note') return null;
        const attrs = IntegrationsWebhookComments.record(body.object_attributes);
        const issue = IntegrationsWebhookComments.record(body.issue);
        const user = IntegrationsWebhookComments.record(body.user);
        if (!attrs || attrs.noteable_type !== 'Issue' || issue?.confidential === true) return null;
        const action = typeof attrs.action === 'string' ? IntegrationsWebhookComments.GITLAB_ACTIONS[attrs.action] : undefined;
        const issueNumber = IntegrationsWebhookComments.issueNumberOf(issue?.iid);
        if (!action || issueNumber === null) return null;

        const hidden = attrs.system === true || attrs.internal === true || attrs.confidential === true;
        if (hidden && action === 'created') return null;
        const effective = hidden ? 'deleted' : action;
        const comment = IntegrationsProviderComments.normalize({
            id: attrs.id,
            body: attrs.note,
            login: action === 'created' ? user?.username : '',
            avatarUrl: action === 'created' ? user?.avatar_url : null,
            createdAt: attrs.created_at,
            updatedAt: attrs.updated_at,
            hidden,
            requireContent: effective !== 'deleted',
        });
        if (!comment) return null;
        return { action: effective, issueNumber, comment, authorKnown: action === 'created' };
    }

    async apply(args: IntegrationsApplyCommentEventArgs): Promise<void> {
        for (const integration of args.integrations) {
            await this.applyTo({ integration, event: args.event });
        }
    }

    private async applyTo(args: IntegrationsApplyToIntegrationArgs): Promise<void> {
        const { integration, event } = args;
        const mapped = await this.repository.fetchMappedTaskForIssue({ integrationId: integration.id, issueNumber: event.issueNumber });
        if (!mapped) return;
        const links = this.access.links({ integration, issueNumber: event.issueNumber });
        if (!links) return;

        const provider = integration.provider as CommentProvider;
        const deleted = event.action === 'deleted';
        const result = await this.importer.applyBatch({
            goalId: mapped.goalId,
            integrationId: integration.id,
            taskId: mapped.mapping.taskId,
            provider,
            baseUrl: this.access.baseUrl(provider),
            links,
            commentUrl: (commentId) => this.access.commentUrl({ integration, issueNumber: event.issueNumber, commentId }) ?? '',
            comments: deleted
                ? []
                : [
                    {
                        id: event.comment.id,
                        markdown: event.comment.body,
                        login: event.authorKnown ? event.comment.login : null,
                        avatarUrl: event.authorKnown ? event.comment.avatarUrl : null,
                        createdAt: event.comment.createdAt,
                        updatedAt: event.comment.updatedAt,
                    },
                ],
            deletedIds: deleted ? [event.comment.id] : [],
        });
        for (const commentId of result.adoptedNeedingRun) await IntegrationsCommentOutbound.enqueue({ commentId });
    }

    private static fromIssueComment(body: Record<string, unknown>): IntegrationsCommentEvent | null {
        const action = IntegrationsWebhookComments.ACTIONS.find((known) => known === body.action);
        const issueNumber = IntegrationsWebhookComments.issueNumberOf(IntegrationsWebhookComments.record(body.issue)?.number);
        if (!action || issueNumber === null) return null;
        const raw = IntegrationsWebhookComments.record(body.comment);
        const user = IntegrationsWebhookComments.record(raw?.user);
        const comment = IntegrationsProviderComments.normalize({
            id: raw?.id,
            body: raw?.body,
            login: user?.login,
            avatarUrl: user?.avatar_url,
            createdAt: raw?.created_at,
            updatedAt: raw?.updated_at,
            hidden: false,
            requireContent: action !== 'deleted',
        });
        if (!comment) return null;
        return { action, issueNumber, comment, authorKnown: true };
    }

    private static record(value: unknown): Record<string, unknown> | null {
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    }

    private static issueNumberOf(raw: unknown): number | null {
        return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= 2147483647 ? raw : null;
    }
}
