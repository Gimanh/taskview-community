import type { CommentProvider, CommentsSchemaTypeForSelect } from 'taskview-db-schemas';
import { eventBus } from '../../core/EventBus';
import { getJobQueue } from '../../core/JobQueue';
import { $logger } from '../../modules/logget';
import { CommentOutboundComposer } from '../comments/CommentOutboundComposer';
import { CommentOutboundMarker } from '../comments/CommentOutboundMarker';
import { CommentsExternalRepository } from '../comments/CommentsExternalRepository';
import { CommentsRepository } from '../comments/CommentsRepository';
import { CommentEvents } from '../comments/types';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsProviderComments } from './IntegrationsProviderComments';
import { IntegrationsProviderError } from './IntegrationsProviderError';
import { IntegrationsRepository } from './IntegrationsRepository';
import {
    INTEGRATIONS_COMMENT_OUTBOUND_QUEUE,
    type IntegrationsOutboundAction,
    type IntegrationsOutboundEnqueueArgs,
    type IntegrationsOutboundFailureArgs,
    type IntegrationsOutboundRemoteArgs,
    type IntegrationsOutboundStepArgs,
    type IntegrationsOutboundTargetArgs,
    type IntegrationsOutboundTargetResult,
    type IntegrationsOutboundUrlArgs,
} from './types';

// Delivers TaskView comments to the linked issue: post, update, delete. At most once per comment, through a
// per-comment lease, the attempt committed before each post, and a marker search when an outcome is unknown
export class IntegrationsCommentOutbound {
    static readonly MAX_ATTEMPTS = 5;
    private static readonly BASE_DELAY_SECONDS = 30;
    private static readonly BUSY_DELAY_SECONDS = 30;
    private static readonly MAX_STEPS = 3;
    private static readonly SEARCH_WINDOW_MS = 5 * 60 * 1000;

    private readonly repository = new IntegrationsRepository();
    private readonly comments = new CommentsExternalRepository();
    private readonly commentRows = new CommentsRepository();
    private readonly access = new IntegrationsProviderAccess();

    static async enqueue(args: IntegrationsOutboundEnqueueArgs): Promise<void> {
        await getJobQueue().send(
            INTEGRATIONS_COMMENT_OUTBOUND_QUEUE,
            { commentId: args.commentId },
            args.startAfter ? { startAfter: args.startAfter } : {},
        );
    }

    static async run(commentId: number): Promise<void> {
        await new IntegrationsCommentOutbound().deliver(commentId);
    }

    async target(args: IntegrationsOutboundTargetArgs): Promise<IntegrationsOutboundTargetResult> {
        const mapped = await this.repository.fetchMappedTask(args.taskId);
        const provider = (mapped?.integration.provider as CommentProvider | undefined) ?? null;
        if (!mapped) return { ok: false, reason: 'not_linked', provider };
        if (args.integrationId !== undefined && args.integrationId !== mapped.integration.id) return { ok: false, reason: 'not_linked', provider };
        const { integration } = mapped;
        if (!integration.repoFullName || !this.access.hasCredentials(integration)) return { ok: false, reason: 'not_linked', provider };
        if (!integration.isActive || !integration.commentsOutboundEnabled) return { ok: false, reason: 'sending_off', provider };
        return { ok: true, target: { integration, mapping: mapped.mapping, provider: integration.provider as CommentProvider } };
    }

    async deliver(commentId: number): Promise<void> {
        const row = await this.comments.lease(commentId);
        if (!row) {
            const existing = await this.comments.getById(commentId);
            if (existing?.origin === 'taskview') await IntegrationsCommentOutbound.enqueue({ commentId, startAfter: IntegrationsCommentOutbound.BUSY_DELAY_SECONDS });
            return;
        }
        try {
            await this.process(row);
        } catch (error) {
            $logger.error({ commentId, kind: (error as Error)?.name }, '[integrations] comment delivery failed');
        } finally {
            if (row.outboundLockedUntil) await this.comments.release({ commentId, lockedUntil: row.outboundLockedUntil });
        }
    }

    private async process(first: CommentsSchemaTypeForSelect): Promise<void> {
        let next: CommentsSchemaTypeForSelect | null = first;
        let remote: IntegrationsProviderComments | null = null;
        let tokenRenewed = false;
        for (let step = 0; next && step < IntegrationsCommentOutbound.MAX_STEPS; step++) {
            const row: CommentsSchemaTypeForSelect = next;
            const action = this.nextAction(row);
            if (action === 'none') return;

            const resolved = await this.target({ taskId: row.taskId, integrationId: row.outboundIntegrationId });
            if (!resolved.ok) {
                if (row.deletedAt === null && row.outboundStatus === 'pending') {
                    await this.announce(await this.comments.fail({ commentId: row.id, error: resolved.reason }));
                }
                return;
            }
            remote ??= await this.remoteFor({ target: resolved.target, renew: false });
            if (!remote) {
                if (row.deletedAt === null) await this.announce(await this.comments.fail({ commentId: row.id, error: 'no_access' }));
                return;
            }

            try {
                const args: IntegrationsOutboundStepArgs = { row, target: resolved.target, comments: remote };
                if (action === 'post') next = await this.post(args);
                else if (action === 'update') next = await this.update(args);
                else if (action === 'confirm') next = await this.confirmPosted(args);
                else next = await this.remove(args);
            } catch (error) {
                const failure = IntegrationsProviderError.from(error);
                if (failure.status === 401 && !tokenRenewed) {
                    tokenRenewed = true;
                    remote = await this.remoteFor({ target: resolved.target, renew: true });
                    if (remote) {
                        next = (await this.comments.getById(row.id)) ?? null;
                        continue;
                    }
                }
                await this.handleFailure({ row, target: resolved.target, error: failure });
                return;
            }
        }
    }

    private async remoteFor(args: IntegrationsOutboundRemoteArgs): Promise<IntegrationsProviderComments | null> {
        const issueNumber = args.target.mapping.issueNumber;
        if (args.renew) {
            const renewed = await this.access.renewAccessToken(args.target.integration.id);
            return renewed ? new IntegrationsProviderComments({ integration: renewed.integration, accessToken: renewed.accessToken, issueNumber }) : null;
        }
        const accessToken = await this.access.getAccessToken(args.target.integration);
        return accessToken ? new IntegrationsProviderComments({ integration: args.target.integration, accessToken, issueNumber }) : null;
    }

    private nextAction(row: CommentsSchemaTypeForSelect): IntegrationsOutboundAction {
        if (row.deletedAt !== null) {
            if (row.outboundStatus === 'deleted_remote') return 'none';
            return row.providerCommentId !== null || row.outboundAttemptedAt !== null ? 'delete' : 'none';
        }
        if (row.outboundStatus === 'failed' || row.outboundStatus === 'deleted_remote') return 'none';
        if (row.providerCommentId === null) return 'post';
        if (row.outboundVersion > (row.outboundPostedVersion ?? 0)) return 'update';
        return row.outboundStatus === 'posted' ? 'none' : 'confirm';
    }

    private async post(args: IntegrationsOutboundStepArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const { row, target } = args;
        if (row.outboundAttemptedAt !== null) {
            const found = await this.findPosted(args);
            if (found) {
                const adopted = await this.comments.adopt({
                    commentId: row.id,
                    taskId: row.taskId,
                    provider: target.provider,
                    providerCommentId: found,
                    url: this.commentUrl({ target, commentId: found }),
                });
                await this.announce(adopted);
                return adopted ?? (await this.comments.getById(row.id));
            }
        }

        const attempt = await this.comments.markAttempt(row.id);
        if (!attempt) return null;
        const providerCommentId = await args.comments.create(await this.compose({ ...args, row: attempt }));
        const recorded = await this.comments.recordPosted({
            commentId: row.id,
            providerCommentId,
            url: this.commentUrl({ target, commentId: providerCommentId }),
            postedVersion: attempt.outboundAttemptVersion ?? attempt.outboundVersion,
        });
        if (recorded === 'conflict') {
            $logger.warn({ commentId: row.id, providerCommentId }, '[integrations] posted comment id already belongs to another row');
            return null;
        }
        const current = recorded ?? (await this.comments.getById(row.id));
        // The row was meanwhile matched to another provider copy: the one just created is a duplicate
        if (!recorded && current?.providerCommentId && current.providerCommentId !== providerCommentId) {
            $logger.warn(
                { commentId: row.id, providerCommentId, keptProviderCommentId: current.providerCommentId },
                '[integrations] removing a duplicate provider copy of a sent comment',
            );
            await args.comments.remove(providerCommentId).catch((error) => {
                const failure = IntegrationsProviderError.from(error);
                $logger.warn(
                    { commentId: row.id, providerCommentId, kind: failure.kind, status: failure.status },
                    '[integrations] duplicate provider copy could not be removed',
                );
            });
        }
        await this.announce(current);
        return current;
    }

    private async update(args: IntegrationsOutboundStepArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const { row } = args;
        const version = row.outboundVersion;
        const found = await args.comments.update({ commentId: row.providerCommentId as string, body: await this.compose(args) });
        if (!found) {
            await this.announce(await this.comments.markDeletedRemoteById(row.id));
            return null;
        }
        return this.comments.setPostedVersion({ commentId: row.id, postedVersion: version });
    }

    private async confirmPosted(args: IntegrationsOutboundStepArgs): Promise<CommentsSchemaTypeForSelect | null> {
        const { row } = args;
        const recorded = await this.comments.recordPosted({
            commentId: row.id,
            providerCommentId: row.providerCommentId as string,
            url: row.externalUrl ?? this.commentUrl({ target: args.target, commentId: row.providerCommentId as string }),
            postedVersion: row.outboundPostedVersion ?? row.outboundVersion,
        });
        await this.announce(recorded === 'conflict' ? null : recorded);
        return null;
    }

    private async remove(args: IntegrationsOutboundStepArgs): Promise<null> {
        const providerCommentId = args.row.providerCommentId ?? (await this.findPosted(args));
        if (providerCommentId) await args.comments.remove(providerCommentId);
        return null;
    }

    private async findPosted(args: IntegrationsOutboundStepArgs): Promise<string | null> {
        const attemptedAt = args.row.outboundAttemptedAt;
        if (!attemptedAt) return null;
        const recent = await args.comments.recent(new Date(attemptedAt.getTime() - IntegrationsCommentOutbound.SEARCH_WINDOW_MS));
        return recent.find((comment) => CommentOutboundMarker.find({ body: comment.body, taskId: args.row.taskId }) === args.row.id)?.id ?? null;
    }

    private async compose(args: IntegrationsOutboundStepArgs): Promise<string> {
        const { row, target } = args;
        const parent = row.parentId !== null ? await this.comments.getById(row.parentId) : null;
        const mentionIds = await this.comments.mentionedUserIds(parent ? [row.id, parent.id] : [row.id]);
        const userIds = [row.authorId, parent?.authorId ?? null, ...mentionIds].filter((id): id is number => id !== null);
        const logins = await this.comments.userLogins([...new Set(userIds)]);
        const fileCount = (await this.commentRows.fileIdsOf(row.id)).length;
        const parentLive = parent && parent.deletedAt === null ? parent : null;

        return CommentOutboundComposer.compose({
            commentId: row.id,
            taskId: row.taskId,
            provider: target.provider,
            authorLogin: row.authorId !== null ? (logins.get(row.authorId) ?? null) : null,
            html: row.body,
            mentionLogins: logins,
            fileCount,
            parent: parent
                ? {
                    origin: parentLive?.origin ?? null,
                    outboundStatus: parentLive?.outboundStatus ?? null,
                    externalLogin: parentLive?.externalLogin ?? null,
                    externalUrl: parentLive?.externalUrl ?? null,
                    authorLogin: parentLive?.authorId ? (logins.get(parentLive.authorId) ?? null) : null,
                    html: parentLive?.body ?? '',
                }
                : null,
        });
    }

    private async handleFailure(args: IntegrationsOutboundFailureArgs): Promise<void> {
        const { row, error: failure } = args;
        $logger.warn(
            { commentId: row.id, integrationId: args.target.integration.id, kind: failure.kind, status: failure.status },
            '[integrations] comment delivery attempt failed',
        );
        if (failure.retryable) {
            const attempts = await this.comments.incrementAttempts(row.id);
            if (attempts < IntegrationsCommentOutbound.MAX_ATTEMPTS) {
                const backoff = IntegrationsCommentOutbound.BASE_DELAY_SECONDS * 2 ** (attempts - 1);
                await IntegrationsCommentOutbound.enqueue({ commentId: row.id, startAfter: Math.max(failure.retryAfterSeconds ?? 0, backoff) });
                return;
            }
            if (row.deletedAt === null) {
                await this.announce(await this.comments.fail({ commentId: row.id, error: failure.kind === 'rate_limited' ? 'rate_limited' : 'provider_error' }));
            }
            return;
        }
        if (row.deletedAt !== null) return;
        const error = failure.kind === 'no_access' || failure.kind === 'not_found' || failure.kind === 'too_long' ? failure.kind : 'provider_error';
        await this.announce(await this.comments.fail({ commentId: row.id, error }));
    }

    private commentUrl(args: IntegrationsOutboundUrlArgs): string {
        return this.access.commentUrl({ integration: args.target.integration, issueNumber: args.target.mapping.issueNumber, commentId: args.commentId }) ?? '';
    }

    private async announce(row: CommentsSchemaTypeForSelect | null): Promise<void> {
        if (!row) return;
        const task = await this.commentRows.getTaskRef(row.taskId);
        if (!task) return;
        eventBus.emit(CommentEvents.ExternalChanged, { goalId: task.goalId, taskId: row.taskId, rootIds: [row.parentId ?? row.id], marksChanged: false });
    }
}
