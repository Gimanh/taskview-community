import type { AppUser } from '../../core/AppUser';
import { GoalPermissions } from '../../types/auth.types';
import { NotificationsRepository } from './repositories/NotificationsRepository';

export class NotificationsManager {
    private readonly user: AppUser;
    public readonly repository: NotificationsRepository;

    constructor(user: AppUser) {
        this.user = user;
        this.repository = new NotificationsRepository();
    }

    async fetchByUser(cursor?: number, organizationId?: number) {
        const userId = this.user.getUserData()?.id;
        if (!userId) return { notifications: [] };
        const goalIds = await this.tokenGoalIds();
        const notifications = await this.repository.fetchByUser({ userId, cursor, organizationId, goalIds });
        return { notifications };
    }

    async markRead(notificationId: number) {
        const userId = this.user.getUserData()?.id;
        if (!userId) return false;
        const goalIds = await this.tokenGoalIds();
        return this.repository.markRead({ notificationId, userId, goalIds });
    }

    async markAllRead(organizationId?: number) {
        const userId = this.user.getUserData()?.id;
        if (!userId) return false;
        const goalIds = await this.tokenGoalIds();
        return this.repository.markAllRead({ userId, organizationId, goalIds });
    }

    /**
     * A notification carries the task text, so a token reaches only those of the projects where it may read tasks.
     * Undefined means no limit: a browser session sees all of the user's notifications.
     */
    private async tokenGoalIds(): Promise<number[] | undefined> {
        if (!this.user.isApiTokenAuth()) return undefined;
        const goalIds = await this.user.goalsManager.fetchAccessibleGoalIds();
        const access = await this.user.permissionsFetcher.getAccessForGoals(goalIds);
        return access.goalIdsWith(GoalPermissions.COMPONENT_CAN_WATCH_CONTENT);
    }
}
