import { type } from 'arktype';
import type { Request, Response } from 'express';
import { $logger } from '../../modules/logget';
import {
    COMMENT_LIST_DEFAULT_LIMIT,
    COMMENT_LIST_MAX_LIMIT,
    CommentArkTypeCommentIdParam,
    CommentArkTypeCreate,
    CommentArkTypeDecision,
    CommentArkTypeListQuery,
    CommentArkTypePin,
    CommentArkTypeTaskIdParam,
    CommentArkTypeTaskState,
    CommentArkTypeUpdate,
    type CommentErrorCode,
    type CommentHandler,
    type CommentResult,
} from './types';

export default class CommentsController {
    private static readonly STATUS_BY_CODE: Record<CommentErrorCode, number> = {
        not_found: 404,
        forbidden: 403,
        invalid: 400,
        rate_limited: 429,
        read_only: 409,
        external_forbidden: 403,
        external_unavailable: 409,
        external_rate_limited: 429,
        not_linked: 409,
        integration_off: 409,
        conflict: 409,
        sync_throttled: 429,
    };

    private sendResult<T>(res: Response, result: CommentResult<T>) {
        if (result.ok) return res.tvJson(result.data);
        if (result.code === 'sync_throttled') {
            const retryAfterSeconds = result.retryAfterSeconds ?? 60;
            res.setHeader('Retry-After', String(retryAfterSeconds));
            return res.status(429).json({ retryAfterSeconds });
        }
        return res.status(CommentsController.STATUS_BY_CODE[result.code]).send(result.message ?? result.code);
    }

    private safely(handler: CommentHandler) {
        return async (req: Request, res: Response) => {
            try {
                await handler(req, res);
            } catch (err) {
                $logger.error(err, '[CommentsController] request failed');
                if (!res.headersSent) res.status(500).end();
            }
        };
    }

    config = this.safely((req, res) => {
        return res.tvJson(req.appUser.commentsManager.config());
    });

    list = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const query = CommentArkTypeListQuery(req.query);
        if (query instanceof type.errors) return res.status(400).send(query.summary);

        const limit = Math.min(Math.max(Math.trunc(query.limit ?? COMMENT_LIST_DEFAULT_LIMIT) || COMMENT_LIST_DEFAULT_LIMIT, 1), COMMENT_LIST_MAX_LIMIT);
        const { beforeId = null, afterId = null, aroundId = null } = query;
        if ([beforeId, afterId, aroundId].filter((id) => id !== null).length > 1) {
            return res.status(400).send('Pass only one of beforeId, afterId and aroundId');
        }
        return this.sendResult(res, await req.appUser.commentsManager.list({ taskId: params.taskId, beforeId, afterId, aroundId, limit }));
    });

    getOne = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.getOne(params.commentId));
    });

    create = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const body = CommentArkTypeCreate(req.body);
        if (body instanceof type.errors) return res.status(400).send(body.summary);

        return this.sendResult(
            res,
            await req.appUser.commentsManager.create({
                taskId: params.taskId,
                body: body.body,
                parentId: body.parentId ?? null,
                fileIds: body.fileIds ?? [],
                postExternal: body.postExternal === true,
            })
        );
    });

    update = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const body = CommentArkTypeUpdate(req.body);
        if (body instanceof type.errors) return res.status(400).send(body.summary);

        return this.sendResult(
            res,
            await req.appUser.commentsManager.update({ commentId: params.commentId, body: body.body, fileIds: body.fileIds ?? null })
        );
    });

    remove = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.remove(params.commentId));
    });

    pinned = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.pinned(params.taskId));
    });

    setPinned = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const body = CommentArkTypePin(req.body ?? {});
        if (body instanceof type.errors) return res.status(400).send(body.summary);

        return this.sendResult(res, await req.appUser.commentsManager.setPinned({ commentId: params.commentId, pinned: body.pinned }));
    });

    decisions = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.decisions(params.taskId));
    });

    setDecision = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const body = CommentArkTypeDecision(req.body ?? {});
        if (body instanceof type.errors) return res.status(400).send(body.summary);

        return this.sendResult(res, await req.appUser.commentsManager.setDecision({ commentId: params.commentId, decided: body.decided }));
    });

    taskState = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.taskState(params.taskId));
    });

    setTaskState = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        const body = CommentArkTypeTaskState(req.body ?? {});
        if (body instanceof type.errors) return res.status(400).send(body.summary);

        return this.sendResult(
            res,
            await req.appUser.commentsManager.setTaskState({
                taskId: params.taskId,
                read: body.read === true,
                following: body.following ?? null,
            })
        );
    });

    mentionable = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.mentionable(params.taskId));
    });

    external = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.external(params.taskId));
    });

    syncExternal = this.safely(async (req, res) => {
        const params = CommentArkTypeTaskIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.syncExternal(params.taskId));
    });

    retryExternal = this.safely(async (req, res) => {
        const params = CommentArkTypeCommentIdParam(req.params);
        if (params instanceof type.errors) return res.status(400).send(params.summary);
        return this.sendResult(res, await req.appUser.commentsManager.retryExternal(params.commentId));
    });
}
