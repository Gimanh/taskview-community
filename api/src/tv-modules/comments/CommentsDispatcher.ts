import { getCentrifugoClient } from '../../core/CentrifugoClient';
import type { Dispatcher } from '../../core/Dispatcher';
import { eventBus } from '../../core/EventBus';
import { $logger } from '../../modules/logget';
import { NotificationMessages } from '../notifications/NotificationMessages';
import { getNotificationService } from '../notifications/NotificationService';
import { NotificationType } from '../notifications/types';
import { CommentsManager } from './CommentsManager';
import { CommentsRepository } from './CommentsRepository';
import {
    COMMENT_SYNCED_MAX_ROOT_IDS,
    COMMENTS_RT_EVENT,
    COMMENTS_SYNCED_RT_EVENT,
    CommentEvents,
    type CommentDecidedPayload,
    type CommentExternalChangedPayload,
    type CommentNotifyArgs,
    type CommentRealtimeArgs,
} from './types';

export class CommentsDispatcher implements Dispatcher {
    private readonly repository = new CommentsRepository();

    register(): void {
        eventBus.on(CommentEvents.Created, async (data) => {
            await this.publish({ goalId: data.goalId, taskId: data.taskId, commentId: data.commentId, parentId: data.parentId, kind: 'created' });
            await this.notify({ payload: data, notifyFollowers: true });
        });
        eventBus.on(CommentEvents.Updated, async (data) => {
            await this.publish({ goalId: data.goalId, taskId: data.taskId, commentId: data.commentId, parentId: data.parentId, kind: 'updated' });
            await this.notify({ payload: data, notifyFollowers: false });
        });
        eventBus.on(CommentEvents.Deleted, (data) =>
            this.publish({ goalId: data.goalId, taskId: data.taskId, commentId: data.commentId, parentId: data.parentId, kind: 'deleted' })
        );
        eventBus.on(CommentEvents.Pinned, (data) =>
            this.publish({ goalId: data.goalId, taskId: data.taskId, commentId: data.commentId, parentId: data.parentId, kind: 'pinned' })
        );
        eventBus.on(CommentEvents.Decided, async (data) => {
            await this.publish({ goalId: data.goalId, taskId: data.taskId, commentId: data.commentId, parentId: data.parentId, kind: 'decided' });
            if (data.decided) await this.notifyDecision(data);
        });
        eventBus.on(CommentEvents.ExternalChanged, (data) => this.publishSynced(data));
    }

    async registerWorkers(): Promise<void> { }

    private async publish(args: CommentRealtimeArgs): Promise<void> {
        const centrifugo = getCentrifugoClient();
        if (!centrifugo.isEnabled()) return;
        try {
            const viewers = await this.viewerIds(args.goalId);
            await centrifugo.broadcastToUsers({ userIds: [...viewers], event: COMMENTS_RT_EVENT, data: { ...args } });
        } catch (err) {
            $logger.error(err, '[CommentsDispatcher] real-time publish failed');
        }
    }

    private async publishSynced(args: CommentExternalChangedPayload): Promise<void> {
        const centrifugo = getCentrifugoClient();
        if (!centrifugo.isEnabled()) return;
        try {
            const viewers = await this.viewerIds(args.goalId);
            const rootIds = [...new Set(args.rootIds)];
            await centrifugo.broadcastToUsers({
                userIds: [...viewers],
                event: COMMENTS_SYNCED_RT_EVENT,
                data: {
                    event: COMMENTS_SYNCED_RT_EVENT,
                    goalId: args.goalId,
                    taskId: args.taskId,
                    rootIds: rootIds.length > COMMENT_SYNCED_MAX_ROOT_IDS ? null : rootIds,
                    marksChanged: args.marksChanged,
                },
            });
        } catch (err) {
            $logger.error(err, '[CommentsDispatcher] real-time sync publish failed');
        }
    }

    private async notify(args: CommentNotifyArgs): Promise<void> {
        const { payload } = args;
        const task = await this.repository.getTaskRef(payload.taskId);
        if (!task || !(await this.isLive(payload.commentId))) return;

        const viewers = await this.viewerIds(task.goalId);

        const alreadyMentioned = await this.repository.notifiedUserIds({ commentId: payload.commentId, type: NotificationType.MENTION });
        const mentioned = payload.mentionedUserIds.filter(
            (userId) => userId !== payload.initiatorId && viewers.has(userId) && !alreadyMentioned.includes(userId)
        );
        const followers = args.notifyFollowers ? await this.followerIds(task.id) : new Set<number>();
        const recipients = [...followers].filter(
            (userId) => userId !== payload.initiatorId && viewers.has(userId) && !mentioned.includes(userId)
        );
        if (mentioned.length === 0 && recipients.length === 0) return;

        const names = await this.repository.userNames([payload.initiatorId]);
        const authorName = names.get(payload.initiatorId) ?? 'Someone';
        const meta = {
            goalId: task.goalId,
            goalListId: task.goalListId,
            organizationId: await this.repository.organizationIdOfGoal(task.goalId),
            commentId: payload.commentId,
        };

        const service = getNotificationService();
        await service.notifyMany(mentioned, NotificationType.MENTION, NotificationMessages.mention(task.description, authorName), meta, task.id);
        await service.notifyMany(recipients, NotificationType.COMMENT, NotificationMessages.comment(task.description, authorName), meta, task.id);

        if (!(await this.isLive(payload.commentId))) await this.repository.deleteNotificationsOf(payload.commentId);
    }

    private async notifyDecision(payload: CommentDecidedPayload): Promise<void> {
        const task = await this.repository.getTaskRef(payload.taskId);
        if (!task || !(await this.isDecision(payload.commentId))) return;

        const [viewers, followers, alreadyNotified] = await Promise.all([
            this.viewerIds(task.goalId),
            this.followerIds(task.id),
            this.repository.notifiedUserIds({ commentId: payload.commentId, type: NotificationType.DECISION }),
        ]);
        const recipients = [...followers].filter(
            (userId) => userId !== payload.initiatorId && viewers.has(userId) && !alreadyNotified.includes(userId)
        );
        if (recipients.length === 0) return;

        const names = await this.repository.userNames([payload.initiatorId]);
        const meta = {
            goalId: task.goalId,
            goalListId: task.goalListId,
            organizationId: await this.repository.organizationIdOfGoal(task.goalId),
            commentId: payload.commentId,
        };
        const message = NotificationMessages.decision(task.description, names.get(payload.initiatorId) ?? 'Someone');
        await getNotificationService().notifyMany(recipients, NotificationType.DECISION, message, meta, task.id);

        if (!(await this.isLive(payload.commentId))) await this.repository.deleteNotificationsOf(payload.commentId);
    }

    private async isDecision(commentId: number): Promise<boolean> {
        const comment = await this.repository.getById(commentId);
        return comment !== null && comment.deletedAt === null && comment.decidedAt !== null;
    }

    private async isLive(commentId: number): Promise<boolean> {
        const comment = await this.repository.getById(commentId);
        return comment !== null && comment.deletedAt === null;
    }

    private async viewerIds(goalId: number): Promise<Set<number>> {
        const viewers = await this.repository.permissionHolders({ goalId, permissions: CommentsManager.VIEW_PERMISSIONS });
        return new Set(viewers.map((viewer) => viewer.userId));
    }

    private async followerIds(taskId: number): Promise<Set<number>> {
        const audience = await this.repository.audience(taskId);
        const followers = new Set<number>([...audience.assigneeUserIds, ...audience.subscribedUserIds]);
        if (audience.creatorId !== null) followers.add(audience.creatorId);
        for (const userId of audience.unsubscribedUserIds) followers.delete(userId);
        return followers;
    }
}
