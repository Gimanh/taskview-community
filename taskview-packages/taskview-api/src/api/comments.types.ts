import type { TvFile } from './files.types';

export type TvCommentAuthor = {
    id: number;
    name: string;
};

export type TvComment = {
    id: number;
    taskId: number;
    parentId: number | null;
    // null when the author's account no longer exists
    author: TvCommentAuthor | null;
    // Sanitized HTML; empty for a deleted comment
    body: string;
    createdAt: string;
    editedAt: string | null;
    // A deleted comment is returned only while it still has replies
    deleted: boolean;
    // When the comment was pinned in its task; null when it is not pinned
    pinnedAt: string | null;
    // When the comment was marked as a decision of its task; null when it is not one
    decidedAt: string | null;
    // Empty for a viewer without file_can_view
    files: TvFile[];
    replies: TvComment[];
};

export type TvCommentPage = {
    // Root comments, oldest first, each with all of its replies
    items: TvComment[];
    // Pass as beforeId to load older root comments; null when there are none
    nextBeforeId: number | null;
    // Pass as afterId to load newer root comments; null when the page ends at the newest one
    nextAfterId: number | null;
};

export type TvCommentTaskState = {
    following: boolean;
    lastReadCommentId: number | null;
};

export type TvCommentsConfig = {
    maxBodyLength: number;
    maxFiles: number;
};

export type TvCommentMentionable = {
    userId: number;
    name: string;
};

// At most one of beforeId, afterId and aroundId
export type TvCommentListArgs = {
    taskId: number;
    beforeId?: number | null;
    afterId?: number | null;
    // A comment or a reply: the page is taken around it
    aroundId?: number | null;
    limit?: number;
};

export type TvCommentCreateArgs = {
    taskId: number;
    body: string;
    parentId?: number | null;
    fileIds?: string[];
};

export type TvCommentUpdateArgs = {
    commentId: number;
    body: string;
    fileIds?: string[];
};

export type TvCommentTaskStateArgs = {
    taskId: number;
    read?: true;
    following?: boolean;
};

export type TvCommentPinArgs = {
    commentId: number;
    pinned: boolean;
};

export type TvCommentPin = {
    commentId: number;
    pinnedAt: string | null;
};

export type TvCommentDecisionArgs = {
    commentId: number;
    decided: boolean;
};

export type TvCommentDecision = {
    commentId: number;
    decidedAt: string | null;
};

export type TvCommentChangeKind = 'created' | 'updated' | 'deleted' | 'pinned' | 'decided';
