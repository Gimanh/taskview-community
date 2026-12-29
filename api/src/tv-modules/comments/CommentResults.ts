import type { CommentErrorCode, CommentResult, CommentThrottledArgs } from './types';

export class CommentResults {
    static ok<T>(data: T): CommentResult<T> {
        return { ok: true, data };
    }

    static fail(code: CommentErrorCode, message?: string): CommentResult<never> {
        return { ok: false, code, message };
    }

    static throttled(args: CommentThrottledArgs): CommentResult<never> {
        return { ok: false, code: 'sync_throttled', message: args.message, retryAfterSeconds: args.retryAfterSeconds };
    }
}
