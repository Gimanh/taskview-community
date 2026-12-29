import { Router } from 'express';
import type { Routable } from '../../types/routable.type';
import { GoalPermissions } from '../../types/auth.types';
import { IsLoggedIn } from '../auth/middlewares/is-logged-in';
import CommentsController from './CommentsController';
import { CommentGoalResolvers } from './middlewares/comment-goal-resolvers';
import { requireCommentPermission } from './middlewares/require-comment-permission';

export default class CommentsRoutes implements Routable {
    private readonly router: ReturnType<typeof Router>;
    private readonly controller: CommentsController;

    constructor() {
        this.router = Router();
        this.controller = new CommentsController();
        this.initRoutes();
    }

    getRouter() {
        return this.router;
    }

    initRoutes() {
        const { COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE } = GoalPermissions;
        const ofTask = CommentGoalResolvers.fromTask;
        const ofComment = CommentGoalResolvers.fromComment;

        this.router.get('/config', [IsLoggedIn], this.controller.config);

        this.router.get('/task/:taskId', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.list);
        this.router.post('/task/:taskId', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], resolveGoalId: ofTask })], this.controller.create);
        this.router.get('/task/:taskId/pinned', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.pinned);
        this.router.get('/task/:taskId/decisions', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.decisions);
        this.router.get('/task/:taskId/state', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.taskState);
        this.router.put('/task/:taskId/state', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.setTaskState);
        this.router.get('/task/:taskId/external', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.external);
        this.router.post('/task/:taskId/external/sync', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.syncExternal);
        this.router.get('/task/:taskId/mentionable', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], allOf: [COMMENT_CAN_VIEW], resolveGoalId: ofTask })], this.controller.mentionable);

        this.router.get('/:commentId', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_VIEW], resolveGoalId: ofComment })], this.controller.getOne);
        this.router.patch('/:commentId', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], resolveGoalId: ofComment })], this.controller.update);

        this.router.put('/:commentId/pin', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], allOf: [COMMENT_CAN_VIEW], resolveGoalId: ofComment })], this.controller.setPinned);
        this.router.put('/:commentId/decision', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], allOf: [COMMENT_CAN_VIEW], resolveGoalId: ofComment })], this.controller.setDecision);
        this.router.post('/:commentId/external/retry', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD], allOf: [COMMENT_CAN_VIEW], resolveGoalId: ofComment })], this.controller.retryExternal);
        this.router.delete('/:commentId', [IsLoggedIn, requireCommentPermission({ anyOf: [COMMENT_CAN_ADD, COMMENT_CAN_MANAGE], resolveGoalId: ofComment })], this.controller.remove);
    }
}
