import { type } from 'arktype';
import type { Request, Response } from 'express';
import type {
    CommentExternalActionKind,
    CommentOrigin,
    CommentOutboundError,
    CommentOutboundStatus,
    CommentProvider,
    CommentsSchemaTypeForSelect,
    FilesSchemaTypeForSelect,
} from 'taskview-db-schemas';
import type MarkdownIt from 'markdown-it';
import type { GoalPermissionsChecker } from '../../core/GoalPermissionsChecker';
import type { Database } from '../../modules/db';
import type { GoalPermissionType } from '../../types/auth.types';
import type { FileDto } from '../files/types';

export const COMMENT_LIST_DEFAULT_LIMIT = 20;
export const COMMENT_LIST_MAX_LIMIT = 50;
export const COMMENTS_RT_EVENT = 'comments.changed';
export const COMMENTS_SYNCED_RT_EVENT = 'comments.synced';
export const COMMENT_SYNCED_MAX_ROOT_IDS = 20;
// Imported comments one task may hold: a public repository is open to anyone, so floods stop here
export const COMMENT_IMPORT_MAX_PER_TASK = 2000;
export const COMMENT_OUTBOUND_STALLED_MS = 30 * 60 * 1000;
export const COMMENT_OUTBOUND_RETRY_AFTER_MS = 10 * 60 * 1000;
export const COMMENT_PROVIDER_LABELS: Record<CommentProvider, string> = { github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea' };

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
    'postExternal?': 'boolean',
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

export type CommentErrorCode =
    | 'not_found'
    | 'forbidden'
    | 'invalid'
    | 'rate_limited'
    | 'read_only'
    | 'external_forbidden'
    | 'external_unavailable'
    | 'external_rate_limited'
    | 'not_linked'
    | 'integration_off'
    | 'conflict'
    | 'sync_throttled';

export type CommentThrottledArgs = {
    message: string;
    retryAfterSeconds: number;
};

export type CommentResult<T> =
    | { ok: true; data: T }
    | { ok: false; code: CommentErrorCode; message?: string; retryAfterSeconds?: number };

export type CommentAuthorDto = {
    id: number;
    name: string;
};

export type CommentExternalDto = {
    provider: CommentProvider;
    login: string;
    avatarUrl: string | null;
    url: string | null;
    truncated: boolean;
};

export type CommentOutboundStatusDto = 'sending' | 'posted' | 'failed' | 'deletedOnProvider';

export type CommentOutboundErrorDto =
    | 'no_access'
    | 'rate_limited'
    | 'not_found'
    | 'too_long'
    | 'sending_off'
    | 'not_linked'
    | 'provider_error'
    | 'stalled';

export type CommentOutboundDto = {
    provider: CommentProvider;
    status: CommentOutboundStatusDto;
    url: string | null;
    error: CommentOutboundErrorDto | null;
    deleteFollows: boolean;
};

export type CommentDto = {
    id: number;
    taskId: number;
    parentId: number | null;
    author: CommentAuthorDto | null;
    external: CommentExternalDto | null;
    outbound: CommentOutboundDto | null;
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
    externalRateLimitPerHour: number;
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
    postExternal: boolean;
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
    outbound: CommentInsertOutbound | null;
};

export type CommentInsertOutbound = {
    provider: CommentProvider;
    integrationId: number;
    ratePerHour: number;
};

export type CommentInsertResult =
    | { ok: true; row: CommentsSchemaTypeForSelect }
    | { ok: false; reason: 'rate_limited' | 'thread_full' | 'parent_gone' | 'external_rate_limited' };

export type CommentUpdateRowArgs = {
    commentId: number;
    body: string;
    bodyText: string;
    mentionedUserIds: number[];
    fileIds: string[] | null;
    bumpOutboundVersion: boolean;
    externalRatePerHour: number;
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
    ExternalChanged: 'comment.externalChanged',
} as const;

export type CommentExternalChangedPayload = {
    goalId: number;
    taskId: number;
    rootIds: number[];
    marksChanged: boolean;
};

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
    deleteFollows: Set<number>;
};

export type CommentFileDtoArgs = {
    file: FilesSchemaTypeForSelect;
    linkedTaskIds: number[];
};

export type CommentsDbTransaction = Parameters<Parameters<Database['dbDrizzle']['transaction']>[0]>[0];

export type CommentImportLinks = {
    linkBase: string;
    projectLinkBase: string | null;
};

export type CommentSanitizeImportedArgs = CommentImportLinks & {
    html: string;
};

export type CommentImportedLinkArgs = {
    href: string | undefined;
    links: CommentImportLinks;
};

export type CommentImportFormatArgs = {
    markdown: string;
    provider: CommentProvider;
    maxBodyLength: number;
    linkBase: string;
    projectLinkBase: string | null;
};

export type CommentImportFormatted = {
    html: string;
    text: string;
    truncated: boolean;
};

export type CommentMarkdownToken = ReturnType<InstanceType<typeof MarkdownIt>['parse']>[number];

export type CommentImportBlock = {
    tokens: CommentMarkdownToken[];
    html: string;
};

export type CommentImportFitArgs = {
    blocks: CommentImportBlock[];
    links: CommentImportLinks;
    maxBodyLength: number;
};

export type CommentImportCutBlockArgs = {
    block: CommentImportBlock;
    links: CommentImportLinks;
    maxBodyLength: number;
};

export type CommentImportSanitizeArgs = {
    html: string;
    links: CommentImportLinks;
};

export type CommentImportFitsArgs = {
    sanitized: CommentSanitized;
    maxBodyLength: number;
};

export type CommentImportCutTextArgs = {
    text: string;
    limit: number;
};

export type CommentAvatarArgs = {
    url: string | null | undefined;
    baseUrl: string;
};

export type CommentPublicNameArgs = {
    login: string | null | undefined;
};

export type CommentMarkdownWriteArgs = {
    html: string;
    provider: CommentProvider;
    mentionLogins: Map<number, string>;
};

export type CommentMarkdownElement = {
    tag: string;
    attrs: Record<string, string>;
    children: CommentMarkdownNode[];
};

export type CommentMarkdownNode = CommentMarkdownElement | string;

export type CommentMarkdownRenderArgs = {
    nodes: CommentMarkdownNode[];
    mentionLogins: Map<number, string>;
    quickActions: boolean;
};

export type CommentMarkdownElementArgs = {
    element: CommentMarkdownElement;
    mentionLogins: Map<number, string>;
    quickActions: boolean;
};

export type CommentMarkdownWrapArgs = {
    content: string;
    marker: string;
};

export type CommentMarkdownLinkArgs = {
    text: string;
    href: string | undefined;
};

export type CommentMarkdownPrefixArgs = {
    text: string;
    first: string;
    rest: string;
};

export type CommentMarkerArgs = {
    taskId: number;
    commentId: number;
};

export type CommentMarkerCheckArgs = CommentMarkerArgs & {
    mac: string;
};

export type CommentMarkerFindArgs = {
    body: string;
    taskId: number;
};

export type CommentOutboundParent = {
    origin: CommentOrigin | null;
    outboundStatus: CommentOutboundStatus | null;
    externalLogin: string | null;
    externalUrl: string | null;
    authorLogin: string | null;
    html: string;
};

export type CommentOutboundVisibleParent = {
    label: string;
    url: string;
    html: string;
    imported: boolean;
};

export type CommentOutboundComposeArgs = {
    commentId: number;
    taskId: number;
    provider: CommentProvider;
    authorLogin: string | null;
    html: string;
    mentionLogins: Map<number, string>;
    fileCount: number;
    parent: CommentOutboundParent | null;
};

export type CommentOutboundQuoteArgs = {
    parent: CommentOutboundVisibleParent;
    provider: CommentProvider;
    mentionLogins: Map<number, string>;
};

export type CommentOutboundBodyArgs = {
    html: string;
    provider: CommentProvider;
    mentionLogins: Map<number, string>;
};

export type CommentOutboundCutArgs = {
    block: string;
    room: number;
};

export type CommentImportSource = {
    id: string;
    markdown: string;
    login: string | null;
    avatarUrl: string | null;
    createdAt: Date;
    updatedAt: Date;
};

export type CommentImportApplyArgs = {
    goalId: number;
    taskId: number;
    integrationId: number;
    provider: CommentProvider;
    baseUrl: string;
    links: CommentImportLinks;
    commentUrl: (providerCommentId: string) => string;
    comments: CommentImportSource[];
    deletedIds: string[];
};

export type CommentImportPrepared = CommentImportSource & {
    formatted: CommentImportFormatted | null;
    url: string;
    login: string | null;
    avatarUrl: string | null;
    adoptCommentId: number | null;
};

export type CommentImportPrepareArgs = {
    source: CommentImportSource;
    args: CommentImportApplyArgs;
    maxBodyLength: number;
    existing: CommentsSchemaTypeForSelect | null;
};

export type CommentImportFormatItemArgs = {
    item: CommentImportPrepared;
    args: CommentImportApplyArgs;
    maxBodyLength: number;
};

export type CommentImportWriteArgs = {
    tx: CommentsDbTransaction;
    args: CommentImportApplyArgs;
    prepared: CommentImportPrepared[];
    maxBodyLength: number;
};

export type CommentImportFormattedItem = CommentImportPrepared & {
    formatted: CommentImportFormatted;
};

export type CommentIdCompareArgs = {
    a: string;
    b: string;
};

export type CommentImportResult = {
    imported: number;
    updated: number;
    deleted: number;
    capped: boolean;
    adoptedNeedingRun: number[];
    changed: boolean;
};

export type CommentImportChanges = CommentImportResult & {
    rootIds: Set<number>;
    marksChanged: boolean;
};

export type CommentStillLinkedArgs = {
    tx: CommentsDbTransaction;
    taskId: number;
    integrationId: number;
};

export type CommentExternalRowsArgs = {
    tx?: CommentsDbTransaction;
    taskId: number;
    provider: CommentProvider;
    providerCommentIds: string[];
};

export type CommentImportInsertArgs = {
    tx: CommentsDbTransaction;
    taskId: number;
    provider: CommentProvider;
    item: CommentImportFormattedItem;
};

export type CommentImportUpdateArgs = {
    tx: CommentsDbTransaction;
    row: CommentsSchemaTypeForSelect;
    item: CommentImportFormattedItem;
};

export type CommentTombstoneInsertArgs = {
    tx: CommentsDbTransaction;
    taskId: number;
    provider: CommentProvider;
    providerCommentId: string;
};

export type CommentRecordActionArgs = {
    tx: CommentsDbTransaction;
    userId: number;
    kind: CommentExternalActionKind;
};

export type CommentCountActionsArgs = CommentRecordActionArgs & {
    seconds: number;
};

export type CommentSyncPressArgs = {
    userId: number;
    perMinute: number;
};

export type CommentSyncPressResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export type CommentTaskInTxArgs = {
    tx: CommentsDbTransaction;
    taskId: number;
};

export type CommentRowInTxArgs = {
    tx: CommentsDbTransaction;
    commentId: number;
};

export type CommentAdoptArgs = {
    tx?: CommentsDbTransaction;
    commentId: number;
    taskId: number;
    provider: CommentProvider;
    providerCommentId: string;
    url: string;
};

export type CommentProviderIdsArgs = {
    taskId: number;
    provider: CommentProvider;
};

export type CommentLiveExternalIds = {
    imported: string[];
    posted: string[];
};

export type CommentOutboundRecordPostedArgs = {
    commentId: number;
    providerCommentId: string;
    url: string;
    postedVersion: number;
};

export type CommentOutboundReleaseArgs = {
    commentId: number;
    lockedUntil: Date;
};

export type CommentOutboundPostedVersionArgs = {
    commentId: number;
    postedVersion: number;
};

export type CommentOutboundFailArgs = {
    commentId: number;
    error: CommentOutboundError;
};

export type CommentOutboundRetryArgs = {
    commentId: number;
    status: CommentOutboundStatus;
};

export type CommentOutboundGateArgs = {
    provider: CommentProvider;
    checker: GoalPermissionsChecker;
};

export type CommentStatusDtoArgs = {
    row: CommentsSchemaTypeForSelect;
    now: number;
};

export type CommentOutboundDtoArgs = CommentStatusDtoArgs & {
    deleteFollows: boolean;
};

export type CommentStalledArgs = CommentStatusDtoArgs & {
    afterMs: number;
};
