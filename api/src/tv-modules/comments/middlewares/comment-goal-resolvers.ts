import type { Request } from 'express';
import { CommentsRepository } from '../CommentsRepository';
import { COMMENT_MAX_ID } from '../types';

export class CommentGoalResolvers {
    static async fromTask(req: Request): Promise<number | null> {
        const taskId = Number(req.params.taskId);
        if (!Number.isInteger(taskId) || taskId <= 0 || taskId > COMMENT_MAX_ID) return null;
        const task = await new CommentsRepository().getTaskRef(taskId);
        return task?.goalId ?? null;
    }

    static async fromComment(req: Request): Promise<number | null> {
        const commentId = Number(req.params.commentId);
        if (!Number.isInteger(commentId) || commentId <= 0 || commentId > COMMENT_MAX_ID) return null;
        const repository = new CommentsRepository();
        const comment = await repository.getById(commentId);
        if (!comment) return null;
        const task = await repository.getTaskRef(comment.taskId);
        return task?.goalId ?? null;
    }
}
