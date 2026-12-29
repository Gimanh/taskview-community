import { providerHttp } from './provider-http';
import { timingSafeEqual } from 'crypto';
import type {
    GitLabCreateNoteArgs,
    GitLabDeleteWebhookArgs,
    GitLabIssueArgs,
    GitLabNoteArgs,
    GitLabNotesArgs,
    GitLabProjectArgs,
    GitLabRawIssue,
    GitLabRawNote,
    GitLabRawProject,
    GitLabRawWebhook,
    GitLabUpdateNoteArgs,
    GitLabUpdateWebhookArgs,
    GitLabWebhookArgs,
} from '../types';

export const GITLAB_BASE_URL = process.env.GITLAB_BASE_URL || 'https://gitlab.com';
const GITLAB_API_URL = process.env.GITLAB_API_URL || `${GITLAB_BASE_URL}/api/v4`;
const GITLAB_OAUTH_URL = `${GITLAB_BASE_URL}/oauth/authorize`;
const GITLAB_TOKEN_URL = `${GITLAB_BASE_URL}/oauth/token`;

export type GitLabRepo = {
    id: number;
    path_with_namespace: string;
    name: string;
    visibility: 'private' | 'internal' | 'public';
    description: string | null;
    web_url: string;
};

export type GitLabIssue = {
    iid: number;
    title: string;
    description: string | null;
    state: 'opened' | 'closed';
    web_url: string;
};

export function getGitLabOAuthUrl(state: string): string {
    const clientId = process.env.GITLAB_INTEGRATION_CLIENT_ID;
    const redirectUri = process.env.GITLAB_INTEGRATION_CALLBACK_URL;
    if (!clientId || !redirectUri) {
        throw new Error('GitLab integration OAuth is not configured');
    }
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'api',
        state,
    });
    return `${GITLAB_OAUTH_URL}?${params.toString()}`;
}

export async function exchangeGitLabCode(code: string): Promise<{ accessToken: string; refreshToken: string }> {
    const res = await providerHttp.post<{ access_token: string; refresh_token: string; token_type: string }>(
        GITLAB_TOKEN_URL,
        {
            client_id: process.env.GITLAB_INTEGRATION_CLIENT_ID,
            client_secret: process.env.GITLAB_INTEGRATION_CLIENT_SECRET,
            code,
            grant_type: 'authorization_code',
            redirect_uri: process.env.GITLAB_INTEGRATION_CALLBACK_URL,
        },
    );
    if (!res.data.access_token) {
        throw new Error('Failed to exchange GitLab code for token');
    }
    return {
        accessToken: res.data.access_token,
        refreshToken: res.data.refresh_token,
    };
}

export async function refreshGitLabToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    const res = await providerHttp.post<{ access_token: string; refresh_token: string; token_type: string }>(
        GITLAB_TOKEN_URL,
        {
            client_id: process.env.GITLAB_INTEGRATION_CLIENT_ID,
            client_secret: process.env.GITLAB_INTEGRATION_CLIENT_SECRET,
            refresh_token: refreshToken,
            grant_type: 'refresh_token',
            redirect_uri: process.env.GITLAB_INTEGRATION_CALLBACK_URL,
        },
    );
    if (!res.data.access_token) {
        throw new Error('Failed to refresh GitLab token');
    }
    return {
        accessToken: res.data.access_token,
        refreshToken: res.data.refresh_token,
    };
}

export async function verifyGitLabToken(accessToken: string): Promise<void> {
    await providerHttp.get(`${GITLAB_API_URL}/user`, { headers: { Authorization: `Bearer ${accessToken}` } });
}

export async function fetchGitLabRepos(accessToken: string): Promise<GitLabRepo[]> {
    const repos: GitLabRepo[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
        const res = await providerHttp.get<GitLabRepo[]>(`${GITLAB_API_URL}/projects`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
            params: {
                membership: true,
                per_page: perPage,
                page,
                order_by: 'updated_at',
                sort: 'desc',
            },
        });
        repos.push(...res.data);
        if (res.data.length < perPage) break;
        page++;
    }

    return repos;
}

export async function fetchGitLabIssues(accessToken: string, projectId: number, updatedAfter?: string): Promise<GitLabIssue[]> {
    const issues: GitLabIssue[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
        const res = await providerHttp.get<GitLabIssue[]>(`${GITLAB_API_URL}/projects/${projectId}/issues`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
            params: {
                state: 'all',
                per_page: perPage,
                page,
                order_by: updatedAfter ? 'updated_at' : 'created_at',
                sort: 'desc',
                ...(updatedAfter ? { updated_after: updatedAfter } : {}),
            },
        });
        issues.push(...res.data);
        if (res.data.length < perPage) break;
        page++;
    }

    return issues;
}

export async function createGitLabWebhook(
    accessToken: string,
    projectId: number,
    webhookUrl: string,
    secret: string,
): Promise<{ id: number }> {
    const res = await providerHttp.post<{ id: number }>(
        `${GITLAB_API_URL}/projects/${projectId}/hooks`,
        {
            url: webhookUrl,
            issues_events: true,
            note_events: true,
            token: secret,
        },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        },
    );
    return { id: res.data.id };
}

export async function deleteGitLabWebhook(args: GitLabDeleteWebhookArgs): Promise<void> {
    await providerHttp.delete(`${GITLAB_API_URL}/projects/${args.projectId}/hooks/${encodeURIComponent(args.webhookId)}`, {
        headers: {
            Authorization: `Bearer ${args.accessToken}`,
        },
    });
}

export function verifyGitLabWebhookToken(headerToken: string, secret: string): boolean {
    const received = Buffer.from(headerToken);
    const expected = Buffer.from(secret);
    return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function updateGitLabIssueState(
    accessToken: string,
    projectId: number,
    issueIid: number,
    stateEvent: 'close' | 'reopen',
): Promise<void> {
    await providerHttp.put(
        `${GITLAB_API_URL}/projects/${projectId}/issues/${issueIid}`,
        { state_event: stateEvent },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        },
    );
}


function gitlabHeaders(accessToken: string) {
    return { Authorization: `Bearer ${accessToken}` };
}

function gitlabIssuePath(args: GitLabIssueArgs): string {
    return `${GITLAB_API_URL}/projects/${Number(args.projectId)}/issues/${Number(args.issueIid)}`;
}

export async function fetchGitLabIssue(args: GitLabIssueArgs): Promise<GitLabRawIssue> {
    const res = await providerHttp.get<GitLabRawIssue>(gitlabIssuePath(args), { headers: gitlabHeaders(args.accessToken) });
    return res.data;
}

export async function fetchGitLabIssueNotes(args: GitLabNotesArgs): Promise<GitLabRawNote[]> {
    const params = args.newestFirst
        ? { sort: 'desc', order_by: 'created_at', per_page: 100 }
        : { sort: 'asc', order_by: 'created_at', per_page: 100, page: args.page ?? 1 };
    const res = await providerHttp.get<GitLabRawNote[]>(`${gitlabIssuePath(args)}/notes`, { headers: gitlabHeaders(args.accessToken), params });
    return Array.isArray(res.data) ? res.data : [];
}

export async function fetchGitLabIssueNote(args: GitLabNoteArgs): Promise<GitLabRawNote> {
    const res = await providerHttp.get<GitLabRawNote>(`${gitlabIssuePath(args)}/notes/${args.noteId}`, { headers: gitlabHeaders(args.accessToken) });
    return res.data;
}

export async function createGitLabIssueNote(args: GitLabCreateNoteArgs): Promise<GitLabRawNote> {
    const res = await providerHttp.post<GitLabRawNote>(`${gitlabIssuePath(args)}/notes`, { body: args.body }, { headers: gitlabHeaders(args.accessToken) });
    return res.data;
}

export async function updateGitLabIssueNote(args: GitLabUpdateNoteArgs): Promise<void> {
    await providerHttp.put(`${gitlabIssuePath(args)}/notes/${args.noteId}`, { body: args.body }, { headers: gitlabHeaders(args.accessToken) });
}

export async function deleteGitLabIssueNote(args: GitLabNoteArgs): Promise<void> {
    await providerHttp.delete(`${gitlabIssuePath(args)}/notes/${args.noteId}`, { headers: gitlabHeaders(args.accessToken) });
}

export async function fetchGitLabProject(args: GitLabProjectArgs): Promise<GitLabRawProject> {
    const res = await providerHttp.get<GitLabRawProject>(`${GITLAB_API_URL}/projects/${Number(args.projectId)}`, { headers: gitlabHeaders(args.accessToken) });
    return res.data;
}

export async function fetchGitLabWebhook(args: GitLabWebhookArgs): Promise<GitLabRawWebhook> {
    const res = await providerHttp.get<GitLabRawWebhook>(
        `${GITLAB_API_URL}/projects/${Number(args.projectId)}/hooks/${encodeURIComponent(args.webhookId)}`,
        { headers: gitlabHeaders(args.accessToken) },
    );
    return res.data;
}

// The same URL and token are sent again: GitLab resets the token when the URL changes. Confidential categories stay off
export async function updateGitLabWebhookEvents(args: GitLabUpdateWebhookArgs): Promise<void> {
    await providerHttp.put(
        `${GITLAB_API_URL}/projects/${Number(args.projectId)}/hooks/${encodeURIComponent(args.webhookId)}`,
        { url: args.url, issues_events: true, note_events: true, token: args.token },
        { headers: gitlabHeaders(args.accessToken) },
    );
}
