import axios, { type AxiosInstance } from 'axios';
import { hashSync } from 'bcryptjs';
import { createHmac } from 'crypto';
import { eq } from 'drizzle-orm';
import http from 'http';
import nock from 'nock';
import { IntegrationTaskMapSchema, IntegrationsSchema } from 'taskview-db-schemas';
import { vi } from 'vitest';
import { getCentrifugoClient } from '../../../core/CentrifugoClient';
import { Database } from '../../../modules/db';
import { encrypt } from '../../../utils/crypto';
import type { IntegrationAuthType, IntegrationProvider } from '../types';

export const TEST_LOGIN = 'test@mail.dest';
export const TEST_PASSWORD = 'user1!#Q';

export type InsertIntegrationArgs = {
    provider: IntegrationProvider;
    projectId: number;
    repoFullName?: string | null;
    repoExternalId?: string | null;
    accessToken?: string | null;
    refreshToken?: string | null;
    webhookSecret?: string | null;
    isActive?: boolean;
    authType?: IntegrationAuthType;
    installationId?: string | null;
};

export type TaskRow = { id: number; description: string; note: string | null; complete: boolean; kanban_order: number; source_url: string | null };
export type MappingRow = { id: number; task_id: number; issue_number: number; issue_state: string };
export type IntegrationRow = {
    id: number; provider: string; access_token_encrypted: string | null; refresh_token_encrypted: string | null;
    repo_full_name: string | null; last_synced_at: Date | null;
    auth_type: string; installation_id: string | null; is_active: boolean;
};

export function createApi(port: number): AxiosInstance {
    return axios.create({
        baseURL: `http://localhost:${port}`,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: new http.Agent({ keepAlive: false }),
    });
}

export async function loginAndCreateGoal(api: AxiosInstance, name: string): Promise<{ jwt: string; goalId: number }> {
    const login = await api.post('/module/auth/login', { login: TEST_LOGIN, password: TEST_PASSWORD });
    if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
    const jwt = login.data.access as string;

    const goal = await api.post('/module/goals', { name }, { headers: { Authorization: `Bearer ${jwt}` } });
    if (goal.status !== 200) throw new Error(`goal creation failed: ${goal.status}`);
    const goalId = (goal.data.response.id ?? goal.data.response.goal?.id) as number;
    return { jwt, goalId };
}

export async function cleanupGoal(api: AxiosInstance, jwt: string, goalId: number): Promise<void> {
    const db = Database.getInstance();
    // Integrations cascade to their mappings; tasks have no FK to the goal, so
    // the rows a sync or webhook created are removed explicitly.
    await db.query('DELETE FROM tasks.integrations WHERE project_id = $1', [goalId]);
    await db.query('DELETE FROM tasks.tasks WHERE goal_id = $1', [goalId]);
    await api.delete('/module/goals', { headers: { Authorization: `Bearer ${jwt}` }, data: { goalId } });
}

export async function insertIntegration(args: InsertIntegrationArgs): Promise<number> {
    const db = Database.getInstance();
    const result = await db.query<{ id: number }>(
        `INSERT INTO tasks.integrations
            (provider, project_id, repo_full_name, repo_external_id, access_token_encrypted, refresh_token_encrypted, webhook_secret_encrypted, is_active, auth_type, installation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
            args.provider,
            args.projectId,
            args.repoFullName ?? null,
            args.repoExternalId ?? null,
            args.accessToken ? encrypt(args.accessToken) : null,
            args.refreshToken ? encrypt(args.refreshToken) : null,
            args.webhookSecret ? encrypt(args.webhookSecret) : null,
            args.isActive ?? true,
            args.authType ?? 'oauth',
            args.installationId ?? null,
        ],
    );
    return result.rows[0].id;
}

export async function tasksOfGoal(goalId: number): Promise<TaskRow[]> {
    const db = Database.getInstance();
    const result = await db.query<TaskRow>(
        'SELECT id, description, note, complete, kanban_order, source_url FROM tasks.tasks WHERE goal_id = $1 ORDER BY id',
        [goalId],
    );
    return result.rows;
}

export async function mappingsOf(integrationId: number): Promise<MappingRow[]> {
    const db = Database.getInstance();
    const result = await db.query<MappingRow>(
        'SELECT id, task_id, issue_number, issue_state FROM tasks.integration_task_map WHERE integration_id = $1 ORDER BY issue_number',
        [integrationId],
    );
    return result.rows;
}

export async function integrationsOfGoal(goalId: number): Promise<IntegrationRow[]> {
    const db = Database.getInstance();
    const result = await db.query<IntegrationRow>(
        'SELECT id, provider, access_token_encrypted, refresh_token_encrypted, repo_full_name, last_synced_at, auth_type, installation_id, is_active FROM tasks.integrations WHERE project_id = $1 ORDER BY id',
        [goalId],
    );
    return result.rows;
}

export type CommentWebhookRoute = 'github' | 'github-app' | 'gitea' | 'gitlab';
export type CommentProviderName = 'github' | 'gitlab' | 'gitea';

export type SignWebhookArgs = { body: unknown; secret: string; event?: string };

export function signGithubHeaders(args: SignWebhookArgs): Record<string, string> {
    return {
        'X-GitHub-Event': args.event ?? 'issue_comment',
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', args.secret).update(JSON.stringify(args.body)).digest('hex'),
    };
}

export function signGiteaHeaders(args: SignWebhookArgs): Record<string, string> {
    return {
        'X-Gitea-Event': args.event ?? 'issue_comment',
        'X-Gitea-Signature': createHmac('sha256', args.secret).update(JSON.stringify(args.body)).digest('hex'),
    };
}

export function gitlabTokenHeaders(token: string): Record<string, string> {
    return { 'X-Gitlab-Token': token, 'X-Gitlab-Event': 'Note Hook' };
}

export type SignedWebhookArgs = { route: CommentWebhookRoute; body: unknown; secret: string; event?: string };

export function webhookHeaders(args: SignedWebhookArgs): Record<string, string> {
    if (args.route === 'gitlab') return gitlabTokenHeaders(args.secret);
    if (args.route === 'gitea') return signGiteaHeaders(args);
    return signGithubHeaders(args);
}

export type PostWebhookArgs = { api: AxiosInstance; route: CommentWebhookRoute; body: unknown; headers: Record<string, string>; raw?: string };

export function postWebhook(args: PostWebhookArgs) {
    return args.api.post(`/module/integrations/webhook/${args.route}`, args.raw ?? JSON.stringify(args.body), {
        headers: { 'Content-Type': 'application/json', ...args.headers },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
    });
}

export type CommentPayloadArgs = {
    action: string;
    repo: string;
    repoId?: string;
    installationId?: string;
    issueNumber: number;
    commentId: number | string;
    body: string | null;
    login?: string;
    avatarUrl?: string | null;
    createdAt?: string;
    updatedAt?: string;
    pullRequest?: boolean;
    htmlUrl?: string;
};

export function githubCommentPayload(args: CommentPayloadArgs) {
    return {
        action: args.action,
        issue: {
            number: args.issueNumber,
            title: `Issue ${args.issueNumber}`,
            ...(args.pullRequest ? { pull_request: { url: `https://api.github.com/repos/${args.repo}/pulls/${args.issueNumber}` } } : {}),
        },
        comment: {
            id: args.commentId,
            body: args.body,
            user: { login: args.login ?? 'octo', avatar_url: args.avatarUrl ?? 'https://avatars.githubusercontent.com/u/1?v=4' },
            created_at: args.createdAt ?? '2026-01-01T10:00:00Z',
            updated_at: args.updatedAt ?? args.createdAt ?? '2026-01-01T10:00:00Z',
            html_url: args.htmlUrl ?? `https://github.com/${args.repo}/issues/${args.issueNumber}#issuecomment-${args.commentId}`,
        },
        repository: { full_name: args.repo, ...(args.repoId ? { id: Number(args.repoId) } : {}) },
        ...(args.installationId ? { installation: { id: Number(args.installationId) } } : {}),
        sender: { login: args.login ?? 'octo' },
    };
}

export function giteaCommentPayload(args: CommentPayloadArgs) {
    return {
        action: args.action,
        issue: { number: args.issueNumber, title: `Issue ${args.issueNumber}`, pull_request: args.pullRequest ? { merged: false } : null },
        comment: {
            id: args.commentId,
            body: args.body,
            user: { login: args.login ?? 'octo', avatar_url: args.avatarUrl ?? 'https://gitea.com/avatars/1' },
            created_at: args.createdAt ?? '2026-01-01T10:00:00Z',
            updated_at: args.updatedAt ?? args.createdAt ?? '2026-01-01T10:00:00Z',
            html_url: args.htmlUrl ?? `https://gitea.com/${args.repo}/issues/${args.issueNumber}#issuecomment-${args.commentId}`,
        },
        repository: { full_name: args.repo },
        is_pull: args.pullRequest ?? false,
        sender: { login: args.login ?? 'octo' },
    };
}

export type GitlabNotePayloadArgs = {
    action: 'create' | 'update' | 'delete' | string;
    projectId: string;
    repo: string;
    iid: number;
    noteId: number | string;
    note: string | null;
    system?: boolean;
    internal?: boolean;
    confidential?: boolean;
    issueConfidential?: boolean;
    eventType?: string;
    noteableType?: string;
    username?: string;
    actor?: string;
    avatarUrl?: string | null;
    createdAt?: string;
    updatedAt?: string;
};

export function gitlabNotePayload(args: GitlabNotePayloadArgs) {
    return {
        object_kind: 'note',
        event_type: args.eventType ?? 'note',
        user: { username: args.actor ?? args.username ?? 'octo', avatar_url: args.avatarUrl ?? 'https://gitlab.com/uploads/-/avatar.png' },
        project: { id: Number(args.projectId), path_with_namespace: args.repo },
        object_attributes: {
            id: args.noteId,
            note: args.note,
            noteable_type: args.noteableType ?? 'Issue',
            system: args.system ?? false,
            internal: args.internal ?? false,
            confidential: args.confidential ?? false,
            action: args.action,
            created_at: args.createdAt ?? '2026-01-01 10:00:00 UTC',
            updated_at: args.updatedAt ?? args.createdAt ?? '2026-01-01 10:00:00 UTC',
            url: `https://gitlab.com/${args.repo}/-/issues/${args.iid}#note_${args.noteId}`,
            author: { username: args.username ?? 'octo', avatar_url: args.avatarUrl ?? 'https://gitlab.com/uploads/-/avatar.png' },
        },
        ...(args.noteableType && args.noteableType !== 'Issue'
            ? { merge_request: { iid: args.iid } }
            : { issue: { iid: args.iid, confidential: args.issueConfidential ?? false } }),
    };
}

export type CommentWebhookPayloadArgs = CommentPayloadArgs & { route: CommentWebhookRoute; projectId?: string };

export function commentWebhookPayload(args: CommentWebhookPayloadArgs) {
    if (args.route === 'gitea') return giteaCommentPayload(args);
    if (args.route === 'gitlab') {
        const action = args.action === 'created' ? 'create' : args.action === 'edited' ? 'update' : args.action;
        return gitlabNotePayload({
            action, projectId: args.projectId ?? '0', repo: args.repo, iid: args.issueNumber, noteId: args.commentId, note: args.body,
            username: args.login, avatarUrl: args.avatarUrl, createdAt: args.createdAt, updatedAt: args.updatedAt,
        });
    }
    return githubCommentPayload(args);
}

export const PROVIDER_API: Record<CommentProviderName, string> = {
    github: 'https://api.github.com',
    gitlab: 'https://gitlab.com/api/v4',
    gitea: 'https://gitea.com/api/v1',
};

export type ProviderIssueArgs = { provider: CommentProviderName; repo: string; projectId?: string; issueNumber: number };
export type ProviderCommentArgs = ProviderIssueArgs & { commentId: number | string };

export function issueCommentsPath(args: ProviderIssueArgs): string {
    if (args.provider === 'gitlab') return `/projects/${args.projectId}/issues/${args.issueNumber}/notes`;
    return `/repos/${args.repo}/issues/${args.issueNumber}/comments`;
}

export function commentApiPath(args: ProviderCommentArgs): string {
    if (args.provider === 'gitlab') return `/projects/${args.projectId}/issues/${args.issueNumber}/notes/${args.commentId}`;
    return `/repos/${args.repo}/issues/comments/${args.commentId}`;
}

export function commentLink(args: ProviderCommentArgs): string {
    if (args.provider === 'gitlab') return `https://gitlab.com/${args.repo}/-/issues/${args.issueNumber}#note_${args.commentId}`;
    if (args.provider === 'gitea') return `https://gitea.com/${args.repo}/issues/${args.issueNumber}#issuecomment-${args.commentId}`;
    return `https://github.com/${args.repo}/issues/${args.issueNumber}#issuecomment-${args.commentId}`;
}

export function listPageQuery(provider: CommentProviderName, page: number): Record<string, string> | null {
    if (provider === 'gitea') return null;
    if (provider === 'gitlab') return { sort: 'asc', order_by: 'created_at', per_page: '100', page: String(page) };
    return { per_page: '100', page: String(page) };
}

export type ApiCommentArgs = {
    provider: CommentProviderName;
    id: number | string;
    body: string;
    login?: string;
    createdAt?: string;
    updatedAt?: string;
    system?: boolean;
    internal?: boolean;
    confidential?: boolean;
};

export function apiComment(args: ApiCommentArgs) {
    const createdAt = args.createdAt ?? '2026-01-01T10:00:00Z';
    if (args.provider === 'gitlab') {
        return {
            id: args.id, body: args.body, author: { username: args.login ?? 'octo', avatar_url: 'https://gitlab.com/uploads/-/avatar.png' },
            system: args.system ?? false, internal: args.internal ?? false, confidential: args.confidential ?? false,
            noteable_type: 'Issue', created_at: createdAt, updated_at: args.updatedAt ?? createdAt,
        };
    }
    return {
        id: args.id, body: args.body,
        user: { login: args.login ?? 'octo', avatar_url: args.provider === 'gitea' ? 'https://gitea.com/avatars/1' : 'https://avatars.githubusercontent.com/u/1?v=4' },
        created_at: createdAt, updated_at: args.updatedAt ?? createdAt, html_url: 'https://evil.example/ignored',
    };
}

export type NockListingArgs = ProviderIssueArgs & { pages: unknown[][]; headers?: Record<string, string> };

export function nockListing(args: NockListingArgs): void {
    const scope = nock(PROVIDER_API[args.provider]);
    if (args.provider === 'gitlab') {
        scope.get(`/projects/${args.projectId}/issues/${args.issueNumber}`).reply(200, { iid: args.issueNumber, confidential: false });
    }
    args.pages.forEach((items, index) => {
        const query = listPageQuery(args.provider, index + 1);
        const interceptor = scope.get(issueCommentsPath(args));
        (query ? interceptor.query(query) : interceptor).reply(200, items, args.headers);
    });
}

export type LinkIssueArgs = { integrationId: number; goalId: number; issueNumber: number; description?: string };

export async function linkIssue(args: LinkIssueArgs): Promise<number> {
    const db = Database.getInstance();
    const task = await db.query<{ id: number }>(
        'INSERT INTO tasks.tasks (goal_id, description, complete) VALUES ($1, $2, false) RETURNING id',
        [args.goalId, args.description ?? `Issue ${args.issueNumber}`],
    );
    await db.query(
        'INSERT INTO tasks.integration_task_map (integration_id, task_id, issue_number, issue_state) VALUES ($1, $2, $3, $4)',
        [args.integrationId, task.rows[0].id, args.issueNumber, 'open'],
    );
    return task.rows[0].id;
}

export type CommentRow = {
    id: number; task_id: number; author_id: number | null; parent_id: number | null; body: string; body_text: string;
    created_at: Date; edited_at: Date | null; deleted_at: Date | null; pinned_at: Date | null; decided_at: Date | null;
    origin: 'provider' | 'taskview' | null; provider: CommentProviderName | null; provider_comment_id: string | null;
    provider_updated_at: Date | null; provider_truncated: boolean;
    external_login: string | null; external_avatar_url: string | null; external_url: string | null;
    outbound_status: string | null; outbound_error: string | null; outbound_integration_id: number | null;
    outbound_version: number; outbound_posted_version: number | null; outbound_attempt_version: number | null;
    outbound_attempts: number; outbound_queued_at: Date | null; outbound_attempted_at: Date | null; outbound_locked_until: Date | null;
};

export async function commentsOfTask(taskId: number): Promise<CommentRow[]> {
    const result = await Database.getInstance().query<CommentRow>('SELECT * FROM tv_comments.comments WHERE task_id = $1 ORDER BY id', [taskId]);
    return result.rows;
}

export async function commentRow(commentId: number): Promise<CommentRow> {
    const result = await Database.getInstance().query<CommentRow>('SELECT * FROM tv_comments.comments WHERE id = $1', [commentId]);
    return result.rows[0];
}

export type InsertImportedCommentArgs = {
    taskId: number;
    provider: CommentProviderName;
    providerCommentId: string;
    body?: string;
    login?: string;
    avatarUrl?: string | null;
    url?: string | null;
    truncated?: boolean;
    createdAt?: string;
    providerUpdatedAt?: string;
    parentId?: number | null;
    deleted?: boolean;
};

export async function insertImportedComment(args: InsertImportedCommentArgs): Promise<number> {
    const deleted = args.deleted ?? false;
    const body = deleted ? '' : (args.body ?? `<p>imported ${args.providerCommentId}</p>`);
    const result = await Database.getInstance().query<{ id: number }>(
        `INSERT INTO tv_comments.comments
            (task_id, author_id, parent_id, body, body_text, created_at, deleted_at, origin, provider, provider_comment_id,
             provider_updated_at, provider_truncated, external_login, external_avatar_url, external_url)
         VALUES ($1, NULL, $2, $3, $4, COALESCE($5::timestamp, now()), CASE WHEN $6 THEN now() ELSE NULL END, 'provider', $7, $8,
             COALESCE($9::timestamp, $5::timestamp, now()), $10, $11, $12, $13)
         RETURNING id`,
        [
            args.taskId, args.parentId ?? null, body, body.replace(/<[^>]+>/g, ' ').trim(), args.createdAt ?? null, deleted,
            args.provider, args.providerCommentId, args.providerUpdatedAt ?? null, args.truncated ?? false,
            deleted ? '' : (args.login ?? 'octocat'),
            deleted ? null : (args.avatarUrl === undefined ? 'https://avatars.githubusercontent.com/u/583231?v=4' : args.avatarUrl),
            deleted ? null : (args.url === undefined ? `https://github.com/o/r/issues/1#issuecomment-${args.providerCommentId}` : args.url),
        ],
    );
    return result.rows[0].id;
}

export type SentCommentStatus = 'pending' | 'posted' | 'failed' | 'deleted_remote';

export type InsertSentCommentArgs = {
    taskId: number;
    integrationId: number | null;
    authorId: number;
    provider?: CommentProviderName;
    status: SentCommentStatus;
    error?: string | null;
    body?: string;
    parentId?: number | null;
    providerCommentId?: string | null;
    url?: string | null;
    version?: number;
    postedVersion?: number | null;
    attemptVersion?: number | null;
    attempts?: number;
    queuedSecondsAgo?: number | null;
    attemptedSecondsAgo?: number | null;
    lockedSecondsAgo?: number | null;
    createdSecondsAgo?: number;
    deleted?: boolean;
};

export async function insertSentComment(args: InsertSentCommentArgs): Promise<number> {
    const ago = (value: number | null | undefined) => (value === undefined || value === null ? null : value);
    const deleted = args.deleted ?? false;
    const body = deleted ? '' : (args.body ?? '<p>sent from TaskView</p>');
    const result = await Database.getInstance().query<{ id: number }>(
        `INSERT INTO tv_comments.comments
            (task_id, author_id, parent_id, body, body_text, created_at, deleted_at, origin, provider, provider_comment_id, external_url,
             outbound_status, outbound_error, outbound_integration_id, outbound_version, outbound_posted_version, outbound_attempt_version,
             outbound_attempts, outbound_queued_at, outbound_attempted_at, outbound_locked_until)
         VALUES ($1, $2, $3, $4, $5, now() - make_interval(secs => $6), CASE WHEN $7 THEN now() ELSE NULL END, 'taskview', $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17,
             CASE WHEN $18::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $18::float8) END,
             CASE WHEN $19::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $19::float8) END,
             CASE WHEN $20::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $20::float8) END)
         RETURNING id`,
        [
            args.taskId, args.authorId, args.parentId ?? null, body, body.replace(/<[^>]+>/g, ' ').trim(), args.createdSecondsAgo ?? 0, deleted,
            args.provider ?? 'github', args.providerCommentId ?? null, args.url ?? null,
            args.status, args.error ?? null, args.integrationId, args.version ?? 0, args.postedVersion ?? null, args.attemptVersion ?? null,
            args.attempts ?? 0, ago(args.queuedSecondsAgo ?? 0), ago(args.attemptedSecondsAgo), ago(args.lockedSecondsAgo),
        ],
    );
    return result.rows[0].id;
}

export type ColumnTable = 'tasks.integrations' | 'tasks.integration_task_map' | 'tv_comments.comments';

export type SetColumnsArgs = {
    table: ColumnTable;
    id: number;
    values?: Record<string, unknown>;
    secondsAgo?: Record<string, number | null>;
};

export async function setColumns(args: SetColumnsArgs): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const column = (name: string) => {
        if (!/^[a-z_]+$/.test(name)) throw new Error(`not a column name: ${name}`);
        return name;
    };
    for (const [name, value] of Object.entries(args.values ?? {})) {
        params.push(value !== null && typeof value === 'object' ? JSON.stringify(value) : value);
        sets.push(`${column(name)} = $${params.length}`);
    }
    for (const [name, seconds] of Object.entries(args.secondsAgo ?? {})) {
        if (seconds === null) {
            sets.push(`${column(name)} = NULL`);
            continue;
        }
        params.push(seconds);
        sets.push(`${column(name)} = now() - make_interval(secs => $${params.length}::float8)`);
    }
    params.push(args.id);
    const key = args.table === 'tasks.integration_task_map' ? 'task_id' : 'id';
    await Database.getInstance().query(`UPDATE ${args.table} SET ${sets.join(', ')} WHERE ${key} = $${params.length}`, params);
}

export type IntegrationCommentColumns = {
    id: number; is_active: boolean; comment_events: string | null; comments_outbound_enabled: boolean; comments_outbound_default_on: boolean;
    repo_visibility: string | null; sync_locked_until: Date | null; comments_sync_state: string | null; comments_sync_started_at: Date | null;
    comments_sync_heartbeat_at: Date | null; comments_sync_finished_at: Date | null; comments_sync_cursor: number | null;
    comments_sync_result: Record<string, unknown> | null; webhook_id: string | null;
};

export async function integrationColumns(integrationId: number): Promise<IntegrationCommentColumns> {
    const result = await Database.getInstance().query<IntegrationCommentColumns>('SELECT * FROM tasks.integrations WHERE id = $1', [integrationId]);
    return result.rows[0];
}

export type MappingCommentColumns = {
    task_id: number; issue_number: number; comments_synced_at: Date | null; comments_manual_synced_at: Date | null; comments_sync_lease_until: Date | null;
};

export async function mappingColumns(taskId: number): Promise<MappingCommentColumns> {
    const result = await Database.getInstance().query<MappingCommentColumns>(
        'SELECT task_id, issue_number, comments_synced_at, comments_manual_synced_at, comments_sync_lease_until FROM tasks.integration_task_map WHERE task_id = $1',
        [taskId],
    );
    return result.rows[0];
}

export type RowCountsArgs = { taskId: number; commentIds: number[] };
export type RowCounts = { mentions: number; notifications: number; taskStates: number };

export async function rowCounts(args: RowCountsArgs): Promise<RowCounts> {
    const db = Database.getInstance();
    const ids = args.commentIds.length > 0 ? args.commentIds : [0];
    const mentions = await db.query<{ n: string }>('SELECT count(*) AS n FROM tv_comments.comment_mentions WHERE comment_id = ANY($1)', [ids]);
    const notifications = await db.query<{ n: string }>(
        'SELECT count(*) AS n FROM tasks.notifications WHERE comment_id = ANY($1) OR (task_id = $2 AND type LIKE $3)',
        [ids, args.taskId, 'comment%'],
    );
    const states = await db.query<{ n: string }>('SELECT count(*) AS n FROM tv_comments.comment_task_states WHERE task_id = $1', [args.taskId]);
    return { mentions: Number(mentions.rows[0].n), notifications: Number(notifications.rows[0].n), taskStates: Number(states.rows[0].n) };
}

export type ExternalActionKind = 'send' | 'sync';
export type InsertExternalActionArgs = { userId: number; kind: ExternalActionKind; secondsAgo?: number };
export type ClearExternalActionsArgs = { userIds: number[]; kind?: ExternalActionKind };

export async function insertExternalAction(args: InsertExternalActionArgs): Promise<void> {
    await Database.getInstance().query(
        'INSERT INTO tv_comments.comment_external_actions (user_id, kind, created_at) VALUES ($1, $2, now() - make_interval(secs => $3::float8))',
        [args.userId, args.kind, args.secondsAgo ?? 0],
    );
}

export async function clearExternalActions(args: ClearExternalActionsArgs): Promise<void> {
    await Database.getInstance().query(
        'DELETE FROM tv_comments.comment_external_actions WHERE user_id = ANY($1) AND ($2::text IS NULL OR kind = $2)',
        [args.userIds, args.kind ?? null],
    );
}

export async function countExternalActions(args: ClearExternalActionsArgs): Promise<number> {
    const result = await Database.getInstance().query<{ n: string }>(
        'SELECT count(*) AS n FROM tv_comments.comment_external_actions WHERE user_id = ANY($1) AND ($2::text IS NULL OR kind = $2)',
        [args.userIds, args.kind ?? null],
    );
    return Number(result.rows[0].n);
}

export type MarkerForArgs = { taskId: number; commentId: number };

export async function markerFor(args: MarkerForArgs): Promise<string> {
    const { CommentOutboundMarker } = await import('../../comments/CommentOutboundMarker');
    return CommentOutboundMarker.build(args);
}

export type CapturedBroadcast = { userIds: number[]; event: string; data: Record<string, unknown> };

export function captureBroadcasts(): CapturedBroadcast[] {
    const captured: CapturedBroadcast[] = [];
    const centrifugo = getCentrifugoClient();
    vi.spyOn(centrifugo, 'isEnabled').mockReturnValue(true);
    vi.spyOn(centrifugo, 'broadcastToUsers').mockImplementation(async (args) => {
        captured.push({ userIds: [...args.userIds], event: args.event, data: { ...args.data } });
        return true;
    });
    return captured;
}

export type SyncedBroadcastsArgs = { captured: CapturedBroadcast[]; taskId: number };

export function syncedBroadcasts(args: SyncedBroadcastsArgs): CapturedBroadcast[] {
    return args.captured.filter((call) => call.event === 'comments.synced' && call.data.taskId === args.taskId);
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function settle(ms = 350): Promise<void> {
    await pause(ms);
}

export type OutboundEnqueueCall = { commentId: number; startAfter?: number };
export type SyncJobEnqueueCall = { integrationId: number; runStartedAt: string; startAfter?: number };

export async function spyOutboundEnqueue() {
    const { IntegrationsCommentOutbound } = await import('../IntegrationsCommentOutbound');
    return vi.spyOn(IntegrationsCommentOutbound, 'enqueue').mockResolvedValue(undefined as never);
}

export async function spySyncJobEnqueue() {
    const { IntegrationsCommentSyncJob } = await import('../IntegrationsCommentSyncJob');
    return vi.spyOn(IntegrationsCommentSyncJob, 'enqueue').mockResolvedValue(undefined as never);
}

type CallsOf = { mock: { calls: unknown[][] } };

export function outboundEnqueueCalls(spy: CallsOf): OutboundEnqueueCall[] {
    return spy.mock.calls.map((call) => call[0] as OutboundEnqueueCall);
}

export function syncJobEnqueueCalls(spy: CallsOf): SyncJobEnqueueCall[] {
    return spy.mock.calls.map((call) => call[0] as SyncJobEnqueueCall);
}

export async function runOutbound(commentId: number): Promise<void> {
    const { IntegrationsCommentOutbound } = await import('../IntegrationsCommentOutbound');
    await IntegrationsCommentOutbound.run(commentId);
}

export type RunSyncJobArgs = { integrationId: number; runStartedAt: string };

export async function runSyncJob(args: RunSyncJobArgs): Promise<void> {
    const { IntegrationsCommentSyncJob } = await import('../IntegrationsCommentSyncJob');
    await new IntegrationsCommentSyncJob().run(args);
}

export type ReconcileBudget = { deadline: number; maxRequests: number };
export type ReconcileIssueArgs = { integrationId: number; taskId: number; budget?: ReconcileBudget };
export type ReconcileOutcome = {
    status: 'done' | 'partial' | 'failed';
    reason: string | null;
    imported: number;
    updated: number;
    deleted: number;
    requests: number;
};

export async function reconcileIssue(args: ReconcileIssueArgs): Promise<ReconcileOutcome> {
    const { IntegrationsIssueReconciler } = await import('../IntegrationsIssueReconciler');
    const db = Database.getInstance();
    const integration = (await db.dbDrizzle.select().from(IntegrationsSchema).where(eq(IntegrationsSchema.id, args.integrationId)))[0];
    const mapping = (await db.dbDrizzle.select().from(IntegrationTaskMapSchema).where(eq(IntegrationTaskMapSchema.taskId, args.taskId)))[0];
    return new IntegrationsIssueReconciler().reconcile({
        integration,
        mapping,
        budget: args.budget ?? { deadline: Date.now() + 25_000, maxRequests: 300 },
    }) as Promise<ReconcileOutcome>;
}

export type SpecAuth = { headers: { Authorization: string } };
export type SpecUser = { id: number; email: string; login: string; auth: SpecAuth };
export type SpecMember = SpecUser & { collabId: number; roleId: number };
export type CommentSpecFixturesArgs = { api: AxiosInstance; label: string };
export type CreateSpecUserArgs = { label: string; login?: string };
export type AddSpecMemberArgs = { label: string; permissions: string[]; goalId: number; login?: string };
export type TogglePermissionArgs = { roleId: number; permission: string };
export type IssueSpecTokenArgs = { permissions: string[]; goalIds?: number[]; auth?: SpecAuth };

export class CommentSpecFixtures {
    readonly run = Date.now();
    owner!: SpecAuth;
    ownerId = 0;
    ownerLogin = '';
    private readonly api: AxiosInstance;
    private readonly label: string;
    private permissionIds = new Map<string, number>();
    private readonly userIds: number[] = [];
    private readonly tokenIds: number[] = [];
    private readonly goalIds: number[] = [];
    private sequence = 0;

    constructor(args: CommentSpecFixturesArgs) {
        this.api = args.api;
        this.label = args.label;
    }

    async init(): Promise<void> {
        this.owner = await this.login(TEST_LOGIN);
        const row = await Database.getInstance().query<{ id: number; login: string }>('SELECT id, login FROM tv_auth.users WHERE email = $1', [TEST_LOGIN]);
        this.ownerId = row.rows[0].id;
        this.ownerLogin = row.rows[0].login;
        const permissions = await this.api.get('/module/collaborationroles/all-permissions', this.owner);
        if (permissions.status !== 200) throw new Error(`permissions: ${permissions.status}`);
        this.permissionIds = new Map(permissions.data.response.map((p: { id: number; name: string }) => [p.name, p.id]));
    }

    async login(loginName: string): Promise<SpecAuth> {
        const response = await this.api.post('/module/auth/login', { login: loginName, password: TEST_PASSWORD });
        if (response.status !== 200) throw new Error(`login of ${loginName} failed: ${response.status}`);
        return { headers: { Authorization: `Bearer ${response.data.access}` } };
    }

    async createGoal(name: string): Promise<number> {
        const goal = await this.api.post('/module/goals', { name: `${name}-${this.run}` }, this.owner);
        if (goal.status !== 200) throw new Error(`goal: ${goal.status}`);
        const id = (goal.data.response.id ?? goal.data.response.goal?.id) as number;
        this.goalIds.push(id);
        return id;
    }

    async createUser(args: CreateSpecUserArgs): Promise<SpecUser> {
        const seq = ++this.sequence;
        const email = `cx-${this.label}-${args.label}-${this.run}-${seq}@ex.test`;
        const login = args.login ?? `cx${(this.run % 1_000_000).toString(36)}${this.label.slice(0, 4)}${seq}`;
        const row = await Database.getInstance().query<{ id: number }>(
            `INSERT INTO tv_auth.users (login, email, password, block, confirm_email_code) VALUES ($1, $2, $3, 0, '') RETURNING id`,
            [login, email, hashSync(TEST_PASSWORD, 4)],
        );
        this.userIds.push(row.rows[0].id);
        return { id: row.rows[0].id, email, login, auth: await this.login(email) };
    }

    async addMember(args: AddSpecMemberArgs): Promise<SpecMember> {
        const user = await this.createUser({ label: args.label, login: args.login });
        const invited = await this.api.post('/module/collaboration', { goalId: args.goalId, email: user.email }, this.owner);
        if (invited.status !== 200) throw new Error(`invite: ${invited.status}`);
        const collabId: number = invited.data.response.id;
        const role = await this.api.post('/module/collaborationroles', { goalId: args.goalId, roleName: `${args.label}-${this.sequence}` }, this.owner);
        if (role.status !== 200) throw new Error(`role: ${role.status}`);
        const roleId: number = role.data.response.id;
        for (const permission of args.permissions) await this.togglePermission({ roleId, permission });
        const assigned = await this.api.patch('/module/collaboration', { userId: collabId, goalId: args.goalId, roles: [roleId] }, this.owner);
        if (assigned.status !== 200) throw new Error(`assign: ${assigned.status}`);
        return { ...user, collabId, roleId };
    }

    async togglePermission(args: TogglePermissionArgs): Promise<void> {
        const permissionId = this.permissionIds.get(args.permission);
        if (!permissionId) throw new Error(`unknown permission ${args.permission}`);
        const response = await this.api.patch('/module/collaborationroles/role-permission', { roleId: args.roleId, permissionId }, this.owner);
        if (response.status !== 200) throw new Error(`toggle permission: ${response.status}`);
    }

    async issueToken(args: IssueSpecTokenArgs): Promise<SpecAuth> {
        const response = await this.api.post(
            '/module/api-tokens',
            { name: `${this.label}-${this.run}`, allowedPermissions: args.permissions, allowedGoalIds: args.goalIds ?? [] },
            args.auth ?? this.owner,
        );
        if (response.status !== 200) throw new Error(`token: ${response.status}`);
        this.tokenIds.push(response.data.response.item.id);
        return { headers: { Authorization: `Bearer ${response.data.response.token}` } };
    }

    async createTask(goalId: number): Promise<number> {
        const response = await this.api.post('/module/tasks', { goalId, description: `task ${++this.sequence}` }, this.owner);
        if (response.status !== 200) throw new Error(`task: ${response.status}`);
        return response.data.response.id;
    }

    async cleanup(): Promise<void> {
        const db = Database.getInstance();
        for (const id of this.tokenIds) await this.api.delete('/module/api-tokens', { ...this.owner, data: { id } });
        for (const goalId of this.goalIds) {
            await db.query('DELETE FROM tasks.integrations WHERE project_id = $1', [goalId]);
            await db.query('DELETE FROM tasks.tasks WHERE goal_id = $1', [goalId]);
            await this.api.delete('/module/goals', { ...this.owner, data: { goalId } });
        }
        if (this.userIds.length > 0) {
            await db.query(
                'DELETE FROM collaboration.users WHERE email IN (SELECT email FROM tv_auth.users WHERE id = ANY($1))',
                [this.userIds],
            );
            await db.query('DELETE FROM tv_auth.users WHERE id = ANY($1)', [this.userIds]);
        }
    }
}
