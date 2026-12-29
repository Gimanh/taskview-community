import { createHmac, timingSafeEqual } from 'crypto';
import { deriveKey } from '../../utils/crypto';
import type { CommentMarkerArgs, CommentMarkerCheckArgs, CommentMarkerFindArgs } from './types';

// The MAC covers the task too: a marker copied to another task's issue names nothing there
export class CommentOutboundMarker {
    private static readonly LINE = /^<!-- taskview:(\d{1,10}):([0-9a-f]{24}) -->$/;
    private static readonly MAC_LENGTH = 24;
    private static readonly KEY_CONTEXT = 'taskview:comment-marker-key';

    static build(args: CommentMarkerArgs): string {
        return `<!-- taskview:${args.commentId}:${CommentOutboundMarker.mac(args)} -->`;
    }

    static find(args: CommentMarkerFindArgs): number | null {
        const lines = args.body.split('\n');
        for (let index = lines.length - 1; index >= 0; index--) {
            const match = CommentOutboundMarker.LINE.exec(lines[index].trim());
            if (!match) continue;
            const commentId = Number(match[1]);
            if (!Number.isSafeInteger(commentId) || commentId <= 0) return null;
            return CommentOutboundMarker.matches({ taskId: args.taskId, commentId, mac: match[2] }) ? commentId : null;
        }
        return null;
    }

    private static matches(args: CommentMarkerCheckArgs): boolean {
        const expected = Buffer.from(CommentOutboundMarker.mac(args));
        const received = Buffer.from(args.mac);
        return expected.length === received.length && timingSafeEqual(expected, received);
    }

    private static mac(args: CommentMarkerArgs): string {
        return createHmac('sha256', deriveKey(CommentOutboundMarker.KEY_CONTEXT))
            .update(`comment-marker:${args.taskId}:${args.commentId}`)
            .digest('hex')
            .slice(0, CommentOutboundMarker.MAC_LENGTH);
    }
}
