import type { CommentProvider, CommentsSchemaTypeForSelect } from 'taskview-db-schemas';
import type { AppUser } from '../../core/AppUser';
import { eventBus } from '../../core/EventBus';
import { $logger } from '../../modules/logget';
import { GoalPermissions } from '../../types/auth.types';
import { FilesRepository } from '../files/FilesRepository';
import type { FileDto } from '../files/types';
import { IntegrationsCommentOutbound } from '../integrations/IntegrationsCommentOutbound';
import { IntegrationsTaskComments } from '../integrations/IntegrationsTaskComments';
import type { IntegrationsTaskCommentsExternal, IntegrationsTaskSyncResult } from '../integrations/types';
import { CommentsExternalRepository } from './CommentsExternalRepository';
import { CommentBodySanitizer } from './CommentBodySanitizer';
import { CommentResults } from './CommentResults';
import { CommentsConfig } from './CommentsConfig';
import { CommentsRepository } from './CommentsRepository';
import {
    COMMENT_MARKUP_FACTOR,
    COMMENT_OUTBOUND_RETRY_AFTER_MS,
    COMMENT_OUTBOUND_STALLED_MS,
    COMMENT_PROVIDER_LABELS,
    type CommentExternalDto,
    type CommentOutboundDto,
    COMMENT_MAX_DECISIONS,
    COMMENT_MAX_PINNED,
    COMMENT_MAX_REPLIES,
    CommentEvents,
    type CommentCreateArgs,
    type CommentDto,
    type CommentCheckBodyArgs,
    type CommentCheckFilesArgs,
    type CommentFileDtoArgs,
    type CommentInsertOutbound,
    type CommentListArgs,
    type CommentRootsWindow,
    type CommentMentionableDto,
    type CommentPageDto,
    type CommentDecisionArgs,
    type CommentDecisionDto,
    type CommentListMarkedArgs,
    type CommentMarkCommentArgs,
    type CommentPinArgs,
    type CommentPinDto,
    type CommentResult,
    type CommentSanitizeBodyArgs,
    type CommentSanitized,
    type CommentTaskRef,
    type CommentTaskStateArgs,
    type CommentTaskStateDto,
    type CommentToDtoArgs,
    type CommentToDtosArgs,
    type CommentUpdateArgs,
    type CommentWrittenDtoArgs,
    type CommentsConfigDto,
    type CommentStalledArgs,
    type CommentOutboundDtoArgs,
} from './types';

const { ok, fail } = CommentResults;

export class CommentsManager {
    private static readonly TOO_LONG = 'The comment is too long';
    private static readonly TOO_MUCH_MARKUP = 'The comment has too much formatting for its text';
    private static readonly TOO_MANY_PINNED = `A task can have at most ${COMMENT_MAX_PINNED} pinned comments: unpin one first`;
    private static readonly TOO_MANY_DECISIONS = `A task can have at most ${COMMENT_MAX_DECISIONS} decisions: unmark one first`;
    private static readonly EXTERNAL_UNAVAILABLE = 'Sending comments to the provider is not available for this task';
    static readonly VIEW_PERMISSIONS = [GoalPermissions.COMPONENT_CAN_WATCH_CONTENT, GoalPermissions.COMMENT_CAN_VIEW];

    private readonly user: AppUser;
    public readonly repository: CommentsRepository;
    private readonly filesRepository: FilesRepository;
    private readonly externalRepository: CommentsExternalRepository;

    constructor(user: AppUser) {
        this.user = user;
        this.repository = new CommentsRepository();
        this.filesRepository = new FilesRepository();
        this.externalRepository = new CommentsExternalRepository();
    }

    private get userId(): number {
        return this.user.getUserData()?.id as number;
    }

    config(): CommentsConfigDto {
        const { maxBodyLength, maxFiles } = CommentsConfig.fromEnv();
        return { maxBodyLength, maxFiles };
    }

    async list(args: CommentListArgs): Promise<CommentResult<CommentPageDto>> {
        const task = await this.repository.getTaskRef(args.taskId);
        if (!task) return fail('not_found');

        const window = args.aroundId !== null ? await this.rootsAround(args) : await this.rootsPage(args);
        if (!window) return fail('not_found');
        const replies = await this.repository.listReplies(window.roots.map((root) => root.id));
        const items = await this.toDtos({ rows: window.roots, replies, withFiles: await this.canViewFiles(task.goalId) });

        return ok({ items, nextBeforeId: window.nextBeforeId, nextAfterId: window.nextAfterId });
    }

    private async rootsPage(args: CommentListArgs): Promise<CommentRootsWindow> {
        const { taskId, beforeId, afterId, limit } = args;
        const page = await this.repository.listRoots({ taskId, beforeId, afterId, limit: limit + 1 });
        const kept = page.slice(0, limit);
        const more = page.length > limit;

        if (afterId !== null) {
            return { roots: kept, nextBeforeId: kept[0]?.id ?? null, nextAfterId: more ? kept[kept.length - 1].id : null };
        }
        const roots = kept.reverse();
        return {
            roots,
            nextBeforeId: more ? roots[0].id : null,
            nextAfterId: beforeId !== null ? (roots[roots.length - 1]?.id ?? null) : null,
        };
    }

    // The page that holds a given comment: its root with the roots just before and just after it
    private async rootsAround(args: CommentListArgs): Promise<CommentRootsWindow | null> {
        const target = await this.repository.getById(args.aroundId as number);
        if (!target || target.taskId !== args.taskId) return null;
        if (target.parentId !== null && target.deletedAt !== null) return null;
        const root = target.parentId === null ? target : await this.repository.getById(target.parentId);
        if (!root) return null;
        if (root.deletedAt !== null && !(await this.repository.hasLiveReplies(root.id))) return null;

        const olderCount = Math.floor((args.limit - 1) / 2);
        const newerCount = args.limit - 1 - olderCount;
        const [older, newer] = await Promise.all([
            this.repository.listRoots({ taskId: args.taskId, beforeId: root.id, afterId: null, limit: olderCount + 1 }),
            this.repository.listRoots({ taskId: args.taskId, beforeId: null, afterId: root.id, limit: newerCount + 1 }),
        ]);
        const roots = [...older.slice(0, olderCount).reverse(), root, ...newer.slice(0, newerCount)];

        return {
            roots,
            nextBeforeId: older.length > olderCount ? roots[0].id : null,
            nextAfterId: newer.length > newerCount ? roots[roots.length - 1].id : null,
        };
    }

    async getOne(commentId: number): Promise<CommentResult<CommentDto>> {
        const row = await this.repository.getById(commentId);
        if (!row) return fail('not_found');
        const task = await this.repository.getTaskRef(row.taskId);
        if (!task) return fail('not_found');

        const replies = row.parentId === null ? await this.repository.listReplies([row.id]) : [];
        // A deleted comment exists for readers only as the placeholder above its replies
        if (row.deletedAt !== null && replies.length === 0) return fail('not_found');

        const [dto] = await this.toDtos({ rows: [row], replies, withFiles: await this.canViewFiles(task.goalId) });
        return ok(dto);
    }

    async create(args: CommentCreateArgs): Promise<CommentResult<CommentDto>> {
        if (this.isOversized(args.body)) return fail('invalid', CommentsManager.TOO_LONG);
        const task = await this.repository.getTaskRef(args.taskId);
        if (!task) return fail('not_found');

        if (args.parentId !== null) {
            const parent = await this.repository.getById(args.parentId);
            if (!parent || parent.taskId !== task.id || parent.deletedAt !== null) return fail('invalid', 'The comment to reply to was not found');
            if (parent.parentId !== null) return fail('invalid', 'A reply cannot be answered: reply to the comment it belongs to');
        }

        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        const fileIds = [...new Set(args.fileIds)];
        const filesProblem = await this.checkFiles({ fileIds, goalId: task.goalId, checker });
        if (filesProblem) return filesProblem;

        const sanitized = await this.sanitize({ body: args.body, goalId: task.goalId });
        const bodyProblem = this.checkBody({ sanitized, fileCount: fileIds.length });
        if (bodyProblem) return bodyProblem;

        // Asked to post to the provider: refused rather than silently kept in TaskView. The permission is checked
        // before the integration is even looked up
        let outbound: CommentInsertOutbound | null = null;
        if (args.postExternal) {
            if (!checker.hasPermissions(GoalPermissions.COMMENT_CAN_POST_EXTERNAL)) {
                return fail('external_forbidden', 'Posting to the provider needs the permission to post comments externally');
            }
            const resolved = await new IntegrationsCommentOutbound().target({ taskId: task.id });
            if (!resolved.ok) return fail('external_unavailable', CommentsManager.EXTERNAL_UNAVAILABLE);
            outbound = {
                provider: resolved.target.provider,
                integrationId: resolved.target.integration.id,
                ratePerHour: CommentsConfig.fromEnv().externalRateLimitPerHour,
            };
        }

        const inserted = await this.repository.insert({
            taskId: task.id,
            authorId: this.userId,
            parentId: args.parentId,
            body: sanitized.html,
            bodyText: sanitized.text,
            mentionedUserIds: sanitized.mentionedUserIds,
            fileIds,
            rateLimitPerMinute: CommentsConfig.fromEnv().rateLimitPerMinute,
            outbound,
        });
        if (!inserted.ok) {
            if (inserted.reason === 'rate_limited') return fail('rate_limited', 'Too many comments in a minute, try again shortly');
            if (inserted.reason === 'external_rate_limited' && outbound) {
                return fail('external_rate_limited', CommentsManager.externalRateLimited(outbound.provider));
            }
            if (inserted.reason === 'thread_full') return fail('invalid', `A comment can have at most ${COMMENT_MAX_REPLIES} replies: start a new comment`);
            return fail('invalid', 'The comment to reply to was not found');
        }
        let { row } = inserted;
        if (outbound) row = await this.enqueueOutbound(row);
        await this.repository.autoSubscribe({ taskId: task.id, userIds: [...new Set([this.userId, ...sanitized.mentionedUserIds])] });
        await this.repository.markRead({ taskId: task.id, userId: this.userId });

        eventBus.emit(CommentEvents.Created, {
            commentId: row.id,
            taskId: task.id,
            goalId: task.goalId,
            parentId: row.parentId,
            initiatorId: this.userId,
            mentionedUserIds: sanitized.mentionedUserIds,
        });

        return ok(await this.writtenDto({ row, checker }));
    }

    async update(args: CommentUpdateArgs): Promise<CommentResult<CommentDto>> {
        if (this.isOversized(args.body)) return fail('invalid', CommentsManager.TOO_LONG);
        const current = await this.repository.getById(args.commentId);
        if (!current || current.deletedAt !== null) return fail('not_found');
        if (current.origin === 'provider') return this.readOnly(current);
        if (current.authorId !== this.userId) return fail('forbidden', 'Only the author can edit a comment');
        const task = await this.repository.getTaskRef(current.taskId);
        if (!task) return fail('not_found');

        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        const followsProvider = await this.followsProvider(current);
        if (followsProvider && current.provider && !checker.hasPermissions(GoalPermissions.COMMENT_CAN_POST_EXTERNAL)) {
            return fail('external_forbidden', `You can no longer update the copy on ${COMMENT_PROVIDER_LABELS[current.provider]}`);
        }
        const fileIds = args.fileIds === null ? null : [...new Set(args.fileIds)];
        if (fileIds !== null) {
            const attached = new Set(await this.repository.fileIdsOf(current.id));
            const added = fileIds.filter((fileId) => !attached.has(fileId));
            const filesProblem = await this.checkFiles({ fileIds: added, total: fileIds.length, goalId: task.goalId, checker });
            if (filesProblem) return filesProblem;
        }

        const sanitized = await this.sanitize({ body: args.body, goalId: task.goalId });
        const fileCount = fileIds !== null ? fileIds.length : (await this.repository.fileIdsOf(current.id)).length;
        const bodyProblem = this.checkBody({ sanitized, fileCount });
        if (bodyProblem) return bodyProblem;

        const updated = await this.repository.update({
            commentId: current.id,
            body: sanitized.html,
            bodyText: sanitized.text,
            mentionedUserIds: sanitized.mentionedUserIds,
            fileIds,
            bumpOutboundVersion: followsProvider,
            externalRatePerHour: CommentsConfig.fromEnv().externalRateLimitPerHour,
        });
        if (!updated) return fail('not_found');
        if (updated === 'external_rate_limited') return fail('external_rate_limited', CommentsManager.externalRateLimited(current.provider));
        if (followsProvider) await this.enqueueOutbound(updated.row);
        await this.repository.autoSubscribe({ taskId: task.id, userIds: updated.addedMentionUserIds });

        eventBus.emit(CommentEvents.Updated, {
            commentId: current.id,
            taskId: task.id,
            goalId: task.goalId,
            parentId: current.parentId,
            initiatorId: this.userId,
            mentionedUserIds: updated.addedMentionUserIds,
        });

        return ok(await this.writtenDto({ row: updated.row, checker }));
    }

    async remove(commentId: number): Promise<CommentResult<null>> {
        const current = await this.repository.getById(commentId);
        if (!current || current.deletedAt !== null) return fail('not_found');
        if (current.origin === 'provider') return this.readOnly(current);
        const task = await this.repository.getTaskRef(current.taskId);
        if (!task) return fail('not_found');

        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        const isAuthor = current.authorId === this.userId;
        const allowed = isAuthor
            ? checker.hasPermissions(GoalPermissions.COMMENT_CAN_ADD) || checker.hasPermissions(GoalPermissions.COMMENT_CAN_MANAGE)
            : checker.hasPermissions(GoalPermissions.COMMENT_CAN_MANAGE);
        if (!allowed) return fail('forbidden');

        const mayHaveCopy = CommentsManager.mayHaveProviderCopy(current);
        if (!(await this.repository.softDelete(commentId))) return fail('not_found');
        if (mayHaveCopy) await this.enqueueOutbound(current);

        eventBus.emit(CommentEvents.Deleted, {
            commentId,
            taskId: task.id,
            goalId: task.goalId,
            parentId: current.parentId,
            initiatorId: this.userId,
            byModerator: !isAuthor,
        });
        return ok(null);
    }

    async retryExternal(commentId: number): Promise<CommentResult<CommentDto>> {
        const current = await this.repository.getById(commentId);
        if (!current) return fail('not_found');
        if (current.origin !== 'taskview' || current.deletedAt !== null || !current.provider) return fail('conflict', 'Only a comment sent to the provider can be retried');
        if (current.authorId !== this.userId) return fail('forbidden', 'Only the author can retry posting a comment');
        const task = await this.repository.getTaskRef(current.taskId);
        if (!task) return fail('not_found');
        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        if (!checker.hasPermissions(GoalPermissions.COMMENT_CAN_POST_EXTERNAL)) {
            return fail('forbidden', `Posting to ${COMMENT_PROVIDER_LABELS[current.provider]} needs the permission to post comments externally`);
        }
        const status = current.outboundStatus;
        const stalled = status === 'pending' && this.isStalled({ row: current, now: Date.now(), afterMs: COMMENT_OUTBOUND_RETRY_AFTER_MS });
        if (status !== 'failed' && !stalled) return fail('conflict', 'This comment is not waiting for a retry');
        const resolved = await new IntegrationsCommentOutbound().target({ taskId: current.taskId, integrationId: current.outboundIntegrationId });
        if (!resolved.ok) return fail('conflict', CommentsManager.EXTERNAL_UNAVAILABLE);

        const reset = status ? await this.externalRepository.resetForRetry({ commentId: current.id, status }) : null;
        if (!reset) return fail('conflict', 'This comment is not waiting for a retry');
        return ok(await this.writtenDto({ row: await this.enqueueOutbound(reset), checker }));
    }

    async external(taskId: number): Promise<CommentResult<IntegrationsTaskCommentsExternal | null>> {
        const task = await this.repository.getTaskRef(taskId);
        if (!task) return fail('not_found');
        const checker = await this.user.permissionsFetcher.getCheckerForGoal(task.goalId);
        const logins = await this.externalRepository.userLogins([this.userId]);
        return ok(
            await new IntegrationsTaskComments().describe({
                taskId: task.id,
                viewer: {
                    canAdd: checker.hasPermissions(GoalPermissions.COMMENT_CAN_ADD),
                    canPostExternal: checker.hasPermissions(GoalPermissions.COMMENT_CAN_POST_EXTERNAL),
                    login: logins.get(this.userId) ?? null,
                },
            }),
        );
    }

    async syncExternal(taskId: number): Promise<CommentResult<IntegrationsTaskSyncResult>> {
        const task = await this.repository.getTaskRef(taskId);
        if (!task) return fail('not_found');
        const outcome = await new IntegrationsTaskComments().sync({ taskId: task.id, userId: this.userId });
        if (outcome.ok) return ok(outcome.data);
        if (outcome.code === 'throttled') return CommentResults.throttled({ message: 'Comments were synced too recently', retryAfterSeconds: outcome.retryAfterSeconds });
        return fail(outcome.code);
    }

    private static externalRateLimited(provider: CommentProvider | null): string {
        return `Too many comments posted to ${provider ? COMMENT_PROVIDER_LABELS[provider] : 'the provider'} in the last hour, try again later`;
    }

    private static mayHaveProviderCopy(row: CommentsSchemaTypeForSelect): boolean {
        return row.origin === 'taskview' && row.outboundStatus !== 'deleted_remote' && (row.providerCommentId !== null || row.outboundAttemptedAt !== null);
    }

    private async deleteFollowing(rows: CommentsSchemaTypeForSelect[]): Promise<Set<number>> {
        const candidates = rows.filter((row) => row.deletedAt === null && CommentsManager.mayHaveProviderCopy(row));
        const following = new Set<number>();
        const resolved = new Map<string, boolean>();
        const outbound = new IntegrationsCommentOutbound();
        for (const row of candidates) {
            const key = `${row.taskId}:${row.outboundIntegrationId}`;
            if (!resolved.has(key)) {
                resolved.set(key, (await outbound.target({ taskId: row.taskId, integrationId: row.outboundIntegrationId })).ok);
            }
            if (resolved.get(key)) following.add(row.id);
        }
        return following;
    }

    private readOnly(row: CommentsSchemaTypeForSelect): CommentResult<never> {
        const label = row.provider ? COMMENT_PROVIDER_LABELS[row.provider] : 'the provider';
        return fail('read_only', `This comment is synced from ${label}: edit or delete it there`);
    }

    private async followsProvider(row: CommentsSchemaTypeForSelect): Promise<boolean> {
        if (row.origin !== 'taskview') return false;
        if (row.outboundStatus === 'failed' || row.outboundStatus === 'deleted_remote') return false;
        const resolved = await new IntegrationsCommentOutbound().target({ taskId: row.taskId, integrationId: row.outboundIntegrationId });
        return resolved.ok;
    }

    private async enqueueOutbound(row: CommentsSchemaTypeForSelect): Promise<CommentsSchemaTypeForSelect> {
        try {
            await IntegrationsCommentOutbound.enqueue({ commentId: row.id });
            return row;
        } catch (error) {
            $logger.error({ commentId: row.id, kind: (error as Error)?.name }, '[comments] sent comment could not be queued');
            if (row.deletedAt !== null) return row;
            return (await this.externalRepository.fail({ commentId: row.id, error: 'queue_error' })) ?? row;
        }
    }

    private isStalled(args: CommentStalledArgs): boolean {
        const { row, now, afterMs } = args;
        if (row.outboundStatus !== 'pending' || !row.outboundQueuedAt) return false;
        const leased = row.outboundLockedUntil !== null && row.outboundLockedUntil.getTime() > now;
        return !leased && row.outboundQueuedAt.getTime() < now - afterMs;
    }

    private externalDto(row: CommentsSchemaTypeForSelect): CommentExternalDto | null {
        if (row.origin !== 'provider' || !row.provider) return null;
        const deleted = row.deletedAt !== null;
        return {
            provider: row.provider,
            login: deleted ? '' : (row.externalLogin ?? ''),
            avatarUrl: deleted ? null : row.externalAvatarUrl,
            url: deleted ? null : row.externalUrl,
            truncated: deleted ? false : row.providerTruncated,
        };
    }

    private outboundDto(args: CommentOutboundDtoArgs): CommentOutboundDto | null {
        const { row, deleteFollows } = args;
        if (row.origin !== 'taskview' || !row.provider || row.deletedAt !== null) return null;
        const provider = row.provider;
        const url = row.providerCommentId !== null ? row.externalUrl : null;
        if (this.isStalled({ row, now: args.now, afterMs: COMMENT_OUTBOUND_STALLED_MS })) {
            return { provider, status: 'failed', url, error: 'stalled', deleteFollows };
        }
        switch (row.outboundStatus) {
            case 'posted':
                return { provider, status: 'posted', url, error: null, deleteFollows };
            case 'deleted_remote':
                return { provider, status: 'deletedOnProvider', url, error: null, deleteFollows };
            case 'failed':
                return {
                    provider,
                    status: 'failed',
                    url,
                    error: !row.outboundError || row.outboundError === 'queue_error' ? 'provider_error' : row.outboundError,
                    deleteFollows,
                };
            default:
                return { provider, status: 'sending', url, error: null, deleteFollows };
        }
    }

    async pinned(taskId: number): Promise<CommentResult<CommentDto[]>> {
        return this.marked({ taskId, mark: 'pinned' });
    }

    async decisions(taskId: number): Promise<CommentResult<CommentDto[]>> {
        return this.marked({ taskId, mark: 'decision' });
    }

    async setPinned(args: CommentPinArgs): Promise<CommentResult<CommentPinDto>> {
        const result = await this.markComment({ commentId: args.commentId, mark: 'pinned', marked: args.pinned, max: COMMENT_MAX_PINNED });
        if (!result.ok) return result;
        return ok({ commentId: result.data.id, pinnedAt: result.data.pinnedAt?.toISOString() ?? null });
    }

    async setDecision(args: CommentDecisionArgs): Promise<CommentResult<CommentDecisionDto>> {
        const result = await this.markComment({ commentId: args.commentId, mark: 'decision', marked: args.decided, max: COMMENT_MAX_DECISIONS });
        if (!result.ok) return result;
        return ok({ commentId: result.data.id, decidedAt: result.data.decidedAt?.toISOString() ?? null });
    }

    private async marked(args: CommentListMarkedArgs): Promise<CommentResult<CommentDto[]>> {
        const task = await this.repository.getTaskRef(args.taskId);
        if (!task) return fail('not_found');
        const rows = await this.repository.listMarked({ taskId: task.id, mark: args.mark });
        return ok(await this.toDtos({ rows, replies: [], withFiles: await this.canViewFiles(task.goalId) }));
    }

    private async markComment(args: CommentMarkCommentArgs): Promise<CommentResult<CommentsSchemaTypeForSelect>> {
        const current = await this.repository.getById(args.commentId);
        if (!current || current.deletedAt !== null) return fail('not_found');
        const task = await this.repository.getTaskRef(current.taskId);
        if (!task) return fail('not_found');

        const result = await this.repository.setMark({
            commentId: current.id,
            taskId: task.id,
            userId: this.userId,
            mark: args.mark,
            marked: args.marked,
            max: args.max,
        });
        if (!result.ok) {
            if (result.reason !== 'limit') return fail('not_found');
            return fail('invalid', args.mark === 'pinned' ? CommentsManager.TOO_MANY_PINNED : CommentsManager.TOO_MANY_DECISIONS);
        }

        if (result.changed) {
            const payload = { commentId: current.id, taskId: task.id, goalId: task.goalId, parentId: current.parentId, initiatorId: this.userId };
            if (args.mark === 'pinned') eventBus.emit(CommentEvents.Pinned, payload);
            else eventBus.emit(CommentEvents.Decided, { ...payload, decided: args.marked });
        }
        return ok(result.row);
    }

    async taskState(taskId: number): Promise<CommentResult<CommentTaskStateDto>> {
        const task = await this.repository.getTaskRef(taskId);
        if (!task) return fail('not_found');

        const state = await this.repository.getState({ taskId, userId: this.userId });
        const following = state?.subscribed ?? (await this.followsByDefault(task));
        return ok({ following, lastReadCommentId: state?.lastReadCommentId ?? null });
    }

    async setTaskState(args: CommentTaskStateArgs): Promise<CommentResult<CommentTaskStateDto>> {
        const task = await this.repository.getTaskRef(args.taskId);
        if (!task) return fail('not_found');

        if (args.read) await this.repository.markRead({ taskId: task.id, userId: this.userId });
        if (args.following !== null) await this.repository.setSubscribed({ taskId: task.id, userId: this.userId, subscribed: args.following });
        return this.taskState(task.id);
    }

    // Everyone who can read the comments of the task: nobody else would see a mention
    async mentionable(taskId: number): Promise<CommentResult<CommentMentionableDto[]>> {
        const task = await this.repository.getTaskRef(taskId);
        if (!task) return fail('not_found');
        return ok(await this.repository.permissionHolders({ goalId: task.goalId, permissions: CommentsManager.VIEW_PERMISSIONS }));
    }

    // What the author gets back after writing: the replies under the comment only when the author may read comments
    private async writtenDto(args: CommentWrittenDtoArgs): Promise<CommentDto> {
        const canRead = args.checker.hasPermissions(GoalPermissions.COMMENT_CAN_VIEW);
        const replies = canRead && args.row.parentId === null ? await this.repository.listReplies([args.row.id]) : [];
        const [dto] = await this.toDtos({ rows: [args.row], replies, withFiles: args.checker.hasPermissions(GoalPermissions.FILE_CAN_VIEW) });
        return dto;
    }

    // Until the user decides, the creator and the assignees of a task follow it
    private async followsByDefault(task: CommentTaskRef): Promise<boolean> {
        if (task.creatorId === this.userId) return true;
        const email = this.user.getUserData()?.email;
        return email ? this.repository.isAssignee({ taskId: task.id, email }) : false;
    }

    private async canViewFiles(goalId: number): Promise<boolean> {
        return (await this.user.permissionsFetcher.getCheckerForGoal(goalId)).hasPermissions(GoalPermissions.FILE_CAN_VIEW);
    }

    // Checked on what the client sent, before any work is spent on it
    private isOversized(body: string): boolean {
        return body.length > CommentsConfig.fromEnv().maxBodyLength * COMMENT_MARKUP_FACTOR;
    }

    private async sanitize(args: CommentSanitizeBodyArgs): Promise<CommentSanitized> {
        const viewers = await this.repository.permissionHolders({ goalId: args.goalId, permissions: CommentsManager.VIEW_PERMISSIONS });
        return CommentBodySanitizer.sanitize({ html: args.body, mentionable: new Map(viewers.map((viewer) => [viewer.userId, viewer.name])) });
    }

    private checkBody(args: CommentCheckBodyArgs): CommentResult<never> | null {
        const { maxBodyLength } = CommentsConfig.fromEnv();
        const markupLimit = maxBodyLength * COMMENT_MARKUP_FACTOR;
        if (args.sanitized.htmlLength > markupLimit) return fail('invalid', CommentsManager.TOO_MUCH_MARKUP);
        if (args.sanitized.textLength === 0 && args.fileCount === 0) return fail('invalid', 'A comment needs text or a file');
        if (args.sanitized.textLength > maxBodyLength) return fail('invalid', `A comment can be at most ${maxBodyLength} characters long`);
        return null;
    }

    private async checkFiles(args: CommentCheckFilesArgs): Promise<CommentResult<never> | null> {
        const { maxFiles } = CommentsConfig.fromEnv();
        if ((args.total ?? args.fileIds.length) > maxFiles) return fail('invalid', `A comment can have at most ${maxFiles} files`);
        if (args.fileIds.length === 0) return null;
        if (!args.checker.hasPermissions(GoalPermissions.FILE_CAN_VIEW)) return fail('forbidden', 'Attaching files needs the permission to view project files');

        const files = await this.filesRepository.getByIds(args.fileIds);
        const inProject = files.filter((file) => file.goalId === args.goalId);
        if (inProject.length !== args.fileIds.length) return fail('invalid', 'A file does not belong to the project of the task');
        return null;
    }

    private async toDtos(args: CommentToDtosArgs): Promise<CommentDto[]> {
        const all = [...args.rows, ...args.replies];
        const authorIds = [...new Set(all.map((row) => row.authorId).filter((id): id is number => id !== null))];
        const names = await this.repository.userNames(authorIds);
        const files = args.withFiles ? await this.filesByComment(all.map((row) => row.id)) : new Map<number, FileDto[]>();
        const deleteFollows = await this.deleteFollowing(all);

        return args.rows.map((row) =>
            this.toDto({
                row,
                names,
                files,
                deleteFollows,
                replies: args.replies
                    .filter((reply) => reply.parentId === row.id)
                    .map((reply) => this.toDto({ row: reply, names, files, deleteFollows, replies: [] })),
            })
        );
    }

    private toDto(args: CommentToDtoArgs): CommentDto {
        const { row } = args;
        const deleted = row.deletedAt !== null;
        const authorName = row.authorId !== null ? args.names.get(row.authorId) : undefined;
        return {
            id: row.id,
            taskId: row.taskId,
            parentId: row.parentId,
            author: deleted || row.authorId === null || authorName === undefined ? null : { id: row.authorId, name: authorName },
            external: this.externalDto(row),
            outbound: this.outboundDto({ row, now: Date.now(), deleteFollows: args.deleteFollows.has(row.id) }),
            body: deleted ? '' : row.body,
            createdAt: row.createdAt.toISOString(),
            editedAt: deleted ? null : (row.editedAt?.toISOString() ?? null),
            deleted,
            pinnedAt: deleted ? null : (row.pinnedAt?.toISOString() ?? null),
            decidedAt: deleted ? null : (row.decidedAt?.toISOString() ?? null),
            files: deleted ? [] : (args.files.get(row.id) ?? []),
            replies: args.replies,
        };
    }

    private async filesByComment(commentIds: number[]): Promise<Map<number, FileDto[]>> {
        const rows = await this.repository.filesFor(commentIds);
        const linked = await this.filesRepository.linkedTaskIdsFor([...new Set(rows.map((row) => row.file.id))]);
        const byComment = new Map<number, FileDto[]>();
        for (const row of rows) {
            const list = byComment.get(row.commentId) ?? [];
            list.push(this.toFileDto({ file: row.file, linkedTaskIds: linked.get(row.file.id) ?? [] }));
            byComment.set(row.commentId, list);
        }
        return byComment;
    }

    private toFileDto(args: CommentFileDtoArgs): FileDto {
        const { file } = args;
        return {
            id: file.id,
            goalId: file.goalId,
            uploaderId: file.uploaderId,
            uploaderEmail: file.uploaderEmail,
            name: file.name,
            originalName: file.originalName,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            createdAt: file.createdAt.toISOString(),
            linkedTaskIds: args.linkedTaskIds,
        };
    }
}
