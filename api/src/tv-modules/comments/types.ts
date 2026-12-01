import { type } from 'arktype';
import type { Request, Response } from 'express';
import type { CommentsSchemaTypeForSelect, FilesSchemaTypeForSelect } from 'taskview-db-schemas';
import type { GoalPermissionsChecker } from '../../core/GoalPermissionsChecker';
import type { GoalPermissionType } from '../../types/auth.types';
import type { FileDto } from '../files/types';

export const COMMENT_LIST_DEFAULT_LIMIT = 20;
export const COMMENT_LIST_MAX_LIMIT = 50;
export const COMMENTS_RT_EVENT = 'comments.changed';

// Ids are 32-bit integers in the database: anything else is refused before it reaches a query
export const COMMENT_MAX_ID = 2147483647;
// Replies come with their root comment in one piece, so a thread is not allowed to grow without end
export const COMMENT_MAX_REPLIES = 200;
// Markup may outweigh the text it formats, but only so far
export const COMMENT_MARKUP_FACTOR = 6;
// Pinned comments are a short list to keep at hand, not a second thread
export const COMMENT_MAX_PINNED = 20;
export const COMMENT_MAX_DECISIONS = 20;

const toNumber = type('string | number').pipe((v) => Number(v));
const toId = toNumber.to('0 < number.integer <= 2147483647');

export const CommentArkTypeTaskIdParam = type({ taskId: toId });
export const CommentArkTypeCommentIdParam = type({ commentId: toId });
export const CommentArkTypeListQuery = type({ 'beforeId?': toId, 'afterId?': toId, 'aroundId?': toId, 'limit?': toNumber });
export const CommentArkTypeCreate = type({
    body: 'string',
    'parentId?': '0 < number.integer <= 2147483647 | null',
    'fileIds?': 'string.uuid[]',
});
export const CommentArkTypeUpdate = type({
    body: 'string',
    'fileIds?': 'string.uuid[]',
});
export const CommentArkTypePin = type({ pinned: 'boolean' });
export const CommentArkTypeDecision = type({ decided: 'boolean' });
export const CommentArkTypeTaskState = type({
    'read?': 'true',
    'following?': 'boolean',
});

export type CommentErrorCode = 'not_found' | 'forbidden' | 'invalid' | 'rate_limited';

export type CommentResult<T> = { ok: true; data: T } | { ok: false; code: CommentErrorCode; message?: string };

export type CommentAuthorDto = {
    id: number;
    name: string;
};

export type CommentDto = {
    id: number;
    taskId: number;
    parentId: number | null;
    author: CommentAuthorDto | null;
    body: string;
    createdAt: string;
    editedAt: string | null;
    deleted: boolean;
    pinnedAt: string | null;
    decidedAt: string | null;
    files: FileDto[];
    replies: CommentDto[];
};

export type CommentPinDto = {
    commentId: number;
    pinnedAt: string | null;
};

export type CommentDecisionDto = {
    commentId: number;
    decidedAt: string | null;
};

export type CommentPageDto = {
    items: CommentDto[];
    nextBeforeId: number | null;
    nextAfterId: number | null;
};

export type CommentTaskStateDto = {
    following: boolean;
    lastReadCommentId: number | null;
};

export type CommentsConfigDto = {
    maxBodyLength: number;
    maxFiles: number;
};

export type CommentMentionableDto = {
    userId: number;
    name: string;
};

export type CommentsLimits = CommentsConfigDto & {
    rateLimitPerMinute: number;
};

export type CommentsEnvLimit = {
    name: string;
    fallback: number;
    min: number;
    max: number;
};

export type CommentListArgs = {
    taskId: number;
    beforeId: number | null;
    afterId: number | null;
    // A comment or a reply: the page is taken around its root
    aroundId: number | null;
    limit: number;
};

export type CommentRootsArgs = {
    taskId: number;
    beforeId: number | null;
    afterId: number | null;
    limit: number;
};

// Roots oldest first, with the ids to continue from in each direction
export type CommentRootsWindow = {
    roots: CommentsSchemaTypeForSelect[];
    nextBeforeId: number | null;
    nextAfterId: number | null;
};

export type CommentCreateArgs = {
    taskId: number;
    body: string;
    parentId: number | null;
    fileIds: string[];
};

export type CommentUpdateArgs = {
    commentId: number;
    body: string;
    fileIds: string[] | null;
};

export type CommentPinArgs = {
    commentId: number;
    pinned: boolean;
};

export type CommentDecisionArgs = {
    commentId: number;
    decided: boolean;
};

export type CommentMark = 'pinned' | 'decision';

export type CommentListMarkedArgs = {
    taskId: number;
    mark: CommentMark;
};

export type CommentSetMarkArgs = {
    commentId: number;
    taskId: number;
    userId: number;
    mark: CommentMark;
    marked: boolean;
    max: number;
};

export type CommentMarkCommentArgs = {
    commentId: number;
    mark: CommentMark;
    marked: boolean;
    max: number;
};

export type CommentSetMarkResult =
    | { ok: true; row: CommentsSchemaTypeForSelect; changed: boolean }
    | { ok: false; reason: 'gone' | 'limit' };

export type CommentTaskStateArgs = {
    taskId: number;
    read: boolean;
    following: boolean | null;
};

export type CommentTaskRef = {
    id: number;
    goalId: number;
    goalListId: number | null;
    description: string | null;
    creatorId: number | null;
};

export type CommentSanitizeArgs = {
    html: string;
    // Users that may be mentioned: id -> display name. Any other mention becomes plain text
    mentionable: Map<number, string>;
};

export type CommentSanitized = {
    html: string;
    htmlLength: number;
    text: string;
    textLength: number;
    mentionedUserIds: number[];
};

export type CommentInsertArgs = {
    taskId: number;
    authorId: number;
    parentId: number | null;
    body: string;
    bodyText: string;
    mentionedUserIds: number[];
    fileIds: string[];
    // Comments the author may post per minute; 0 turns the limit off
    rateLimitPerMinute: number;
};

export type CommentInsertResult =
    | { ok: true; row: CommentsSchemaTypeForSelect }
    | { ok: false; reason: 'rate_limited' | 'thread_full' | 'parent_gone' };

export type CommentUpdateRowArgs = {
    commentId: number;
    body: string;
    bodyText: string;
    mentionedUserIds: number[];
    fileIds: string[] | null;
};

export type CommentUpdateRowResult = {
    row: CommentsSchemaTypeForSelect;
    addedMentionUserIds: number[];
};

export type CommentNotifiedArgs = {
    commentId: number;
    type: string;
};

export type CommentTaskUserArgs = {
    taskId: number;
    userId: number;
};

export type CommentSetSubscribedArgs = {
    taskId: number;
    userId: number;
    subscribed: boolean;
};

export type CommentAutoSubscribeArgs = {
    taskId: number;
    userIds: number[];
};

export type CommentAssigneeArgs = {
    taskId: number;
    email: string;
};

export type CommentPermissionHoldersArgs = {
    goalId: number;
    permissions: GoalPermissionType[];
};

export type CommentViewer = {
    userId: number;
    name: string;
};

export type CommentAudience = {
    creatorId: number | null;
    assigneeUserIds: number[];
    subscribedUserIds: number[];
    unsubscribedUserIds: number[];
};

export type CommentFileRow = {
    commentId: number;
    file: FilesSchemaTypeForSelect;
};

export type CommentToDtosArgs = {
    rows: CommentsSchemaTypeForSelect[];
    replies: CommentsSchemaTypeForSelect[];
    withFiles: boolean;
};

export type CommentWrittenDtoArgs = {
    row: CommentsSchemaTypeForSelect;
    checker: GoalPermissionsChecker;
};

export type CommentHandler = (req: Request, res: Response) => unknown;

export type CommentPermissionGuardArgs = {
    // The caller needs at least one of these, on top of seeing the task itself
    anyOf: GoalPermissionType[];
    // ...and every one of these
    allOf?: GoalPermissionType[];
    resolveGoalId: CommentGoalIdResolver;
};

export type CommentGoalIdResolver = (req: Request) => Promise<number | null>;

export type CommentChangeKind = 'created' | 'updated' | 'deleted' | 'pinned' | 'decided';

export const CommentEvents = {
    Created: 'comment.created',
    Updated: 'comment.updated',
    Deleted: 'comment.deleted',
    Pinned: 'comment.pinned',
    Decided: 'comment.decided',
} as const;

export type CommentWrittenPayload = {
    commentId: number;
    taskId: number;
    goalId: number;
    parentId: number | null;
    initiatorId: number;
    // Users mentioned by this write for the first time
    mentionedUserIds: number[];
};

export type CommentDeletedPayload = {
    commentId: number;
    taskId: number;
    goalId: number;
    parentId: number | null;
    initiatorId: number;
    // True when someone other than the author removed the comment
    byModerator: boolean;
};

// Sent for pinning and for unpinning alike
export type CommentPinnedPayload = {
    commentId: number;
    taskId: number;
    goalId: number;
    parentId: number | null;
    initiatorId: number;
};

export type CommentDecidedPayload = CommentPinnedPayload & {
    decided: boolean;
};

export type CommentRealtimeArgs = {
    goalId: number;
    taskId: number;
    commentId: number;
    parentId: number | null;
    kind: CommentChangeKind;
};

export type CommentNotifyArgs = {
    payload: CommentWrittenPayload;
    // False for an edit: only the newly mentioned people hear about it
    notifyFollowers: boolean;
};

export type CommentSanitizeBodyArgs = {
    body: string;
    goalId: number;
};

export type CommentCheckBodyArgs = {
    sanitized: CommentSanitized;
    fileCount: number;
};

export type CommentCheckFilesArgs = {
    // Files being attached now; an edit checks only the ones it adds
    fileIds: string[];
    // Files the comment ends up with, when that differs from fileIds
    total?: number;
    goalId: number;
    checker: GoalPermissionsChecker;
};

export type CommentToDtoArgs = {
    row: CommentsSchemaTypeForSelect;
    replies: CommentDto[];
    names: Map<number, string>;
    files: Map<number, FileDto[]>;
};

export type CommentFileDtoArgs = {
    file: FilesSchemaTypeForSelect;
    linkedTaskIds: number[];
};
