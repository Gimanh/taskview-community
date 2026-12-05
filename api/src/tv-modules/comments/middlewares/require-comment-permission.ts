import type { NextFunction, Request, Response } from 'express';
import { $logger } from '../../../modules/logget';
import { GoalPermissions } from '../../../types/auth.types';
import { logError } from '../../../utils/api';
import type { CommentPermissionGuardArgs } from '../types';

export function requireCommentPermission(args: CommentPermissionGuardArgs) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const goalId = await args.resolveGoalId(req).catch(logError);
        if (!goalId) return res.status(404).end();

        const permissions = await req.appUser.permissionsFetcher.getCheckerForGoal(goalId).catch(logError);
        if (!permissions) {
            $logger.error('Can not resolve comment permissions');
            return res.status(500).end();
        }

        if (!permissions.hasPermissions(GoalPermissions.COMPONENT_CAN_WATCH_CONTENT)) return res.status(404).end();
        const holdsAll = (args.allOf ?? []).every((permission) => permissions.hasPermissions(permission));
        if (holdsAll && args.anyOf.some((permission) => permissions.hasPermissions(permission))) return next();
        return res.status(403).end();
    };
}
