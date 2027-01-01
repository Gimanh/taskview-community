import { GoalPermissionsChecker } from '../../core/GoalPermissionsChecker';
import { GoalPermissionsRepository } from '../../core/GoalPermissionsRepository';
import { $logger } from '../../modules/logget';
import { GoalPermissions } from '../../types/auth.types';
import { getNotificationService } from './NotificationService';
import type { ContentAudience, ContentAudienceNotifyArgs, ContentAudienceSplitArgs } from './types';

/**
 * The task text rides in the title of a notification, in the list, in push and in email, but only those with
 * COMPONENT_CAN_WATCH_CONTENT may read it: the others get the same notification without it.
 */
export class NotificationContentAudience {
    static async notify(args: ContentAudienceNotifyArgs): Promise<ContentAudience> {
        const audience = await NotificationContentAudience.split(args);
        const service = getNotificationService();
        if (audience.canWatch.length > 0) {
            await service.notifyMany(audience.canWatch, args.type, args.buildMessage(args.description), args.meta, args.taskId);
        }
        if (audience.cannotWatch.length > 0) {
            await service.notifyMany(audience.cannotWatch, args.type, args.buildMessage(null), args.meta, args.taskId);
        }
        return audience;
    }

    static async split(args: ContentAudienceSplitArgs): Promise<ContentAudience> {
        const permissionsRepo = new GoalPermissionsRepository();
        const audience: ContentAudience = { canWatch: [], cannotWatch: [] };

        await Promise.all(
            args.recipients.map(async (recipient) => {
                // Fail closed per recipient: a failed permission lookup sends this one the message without the text
                const permissions = await permissionsRepo
                    .fetchPermissionsForGoalByUser({ goalId: args.goalId, userId: recipient.userId, email: recipient.email })
                    .catch((err) => {
                        $logger.error(err, `[Notifications] permission check failed for user=${recipient.userId}`);
                        return [];
                    });
                const canWatch = new GoalPermissionsChecker(permissions).hasPermissions(GoalPermissions.COMPONENT_CAN_WATCH_CONTENT);
                (canWatch ? audience.canWatch : audience.cannotWatch).push(recipient.userId);
            }),
        );

        return audience;
    }
}
