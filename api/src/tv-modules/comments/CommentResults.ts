import type { CommentErrorCode, CommentResult } from './types';

export class CommentResults {
    static ok<T>(data: T): CommentResult<T> {
        return { ok: true, data };
    }

    static fail(code: CommentErrorCode, message?: string): CommentResult<never> {
        return { ok: false, code, message };
    }
}
