import { providerHttp } from './provider-http';
import { createHmac, timingSafeEqual } from 'crypto';
import type {
    GiteaCreateWebhookArgs,
    GiteaDeleteWebhookArgs,
    GiteaFetchIssuesArgs,
    GiteaRawComment,
    GiteaRawRepo,
    GiteaUpdateIssueStateArgs,
    GiteaVerifyWebhookSignatureArgs,
    ProviderCreateCommentArgs,
    ProviderIssueCommentsArgs,
    ProviderRepoArgs,
    ProviderRepoCommentArgs,
    ProviderRepoWebhookArgs,
    ProviderUpdateCommentArgs,
} from '../types';
import { repoApiPath } from '../integrations.utils';

export const GITEA_BASE_URL = (process.env.GITEA_BASE_URL || 'https://gitea.com').replace(/\/+$/, '');
const GITEA_API_URL = process.env.GITEA_API_URL || `${GITEA_BASE_URL}/api/v1`;

export type GiteaRepo = {
    id: number;
    full_name: string;
    name: string;
    private: boolean;
    description: string | null;
    html_url: string;
};

export type GiteaIssue = {
    number: number;
    title: string;
    body: string | null;
    state: 'open' | 'closed';
    html_url: string;
};

export function getGiteaOAuthUrl(state: string): string {
    const clientId = process.env.GITEA_INTEGRATION_CLIENT_ID;
    const redirectUri = process.env.GITEA_INTEGRATION_CALLBACK_URL;
    if (!clientId || !redirectUri) {
        throw new Error('Gitea integration OAuth is not configured');
    }
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        state,
    });
    return `${GITEA_BASE_URL}/login/oauth/authorize?${params.toString()}`;
}

export async function exchangeGiteaCode(code: string): Promise<{ accessToken: string; refreshToken: string | null }> {
    const res = await providerHttp.post<{ access_token: string; refresh_token?: string; token_type: string }>(
        `${GITEA_BASE_URL}/login/oauth/access_token`,
        {
            client_id: process.env.GITEA_INTEGRATION_CLIENT_ID,
            client_secret: process.env.GITEA_INTEGRATION_CLIENT_SECRET,
            code,
            grant_type: 'authorization_code',
            redirect_uri: process.env.GITEA_INTEGRATION_CALLBACK_URL,
        },
        {
            headers: { Accept: 'application/json' },
        },
    );
    if (!res.data.access_token) {
        throw new Error('Failed to exchange Gitea code for token');
    }
    return {
        accessToken: res.data.access_token,
        refreshToken: res.data.refresh_token ?? null,
    };
}

export async function refreshGiteaToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    const res = await providerHttp.post<{ access_token: string; refresh_token: string; token_type: string }>(
        `${GITEA_BASE_URL}/login/oauth/access_token`,
        {
            client_id: process.env.GITEA_INTEGRATION_CLIENT_ID,
            client_secret: process.env.GITEA_INTEGRATION_CLIENT_SECRET,
            refresh_token: refreshToken,
            grant_type: 'refresh_token',
        },
        {
            headers: { Accept: 'application/json' },
        },
    );
    if (!res.data.access_token) {
        throw new Error('Failed to refresh Gitea token');
    }
    return {
        accessToken: res.data.access_token,
        refreshToken: res.data.refresh_token,
    };
}

export async function verifyGiteaToken(accessToken: string): Promise<void> {
    await providerHttp.get(`${GITEA_API_URL}/user`, {
        headers: { Authorization: `Bearer ${accessToken}` },
    });
}

export async function fetchGiteaRepos(accessToken: string): Promise<GiteaRepo[]> {
    const repos: GiteaRepo[] = [];
    let page = 1;
    const perPage = 50;

    while (true) {
        const res = await providerHttp.get<GiteaRepo[]>(`${GITEA_API_URL}/user/repos`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
            params: {
                limit: perPage,
                page,
            },
        });
        repos.push(...res.data);
        if (res.data.length < perPage) break;
        page++;
    }

    return repos;
}

export async function fetchGiteaIssues(args: GiteaFetchIssuesArgs): Promise<GiteaIssue[]> {
    const issues: GiteaIssue[] = [];
    let page = 1;
    const perPage = 50;

    while (true) {
        const res = await providerHttp.get<GiteaIssue[]>(`${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues`, {
            headers: {
                Authorization: `Bearer ${args.accessToken}`,
            },
            params: {
                state: 'all',
                // Gitea returns pull requests from the issues endpoint too — this excludes them
                type: 'issues',
                limit: perPage,
                page,
                ...(args.since ? { since: args.since } : {}),
            },
        });
        issues.push(...res.data);
        if (res.data.length < perPage) break;
        page++;
    }

    return issues;
}

export async function createGiteaWebhook(args: GiteaCreateWebhookArgs): Promise<{ id: number }> {
    const res = await providerHttp.post<{ id: number }>(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks`,
        {
            type: 'gitea',
            active: true,
            events: ['issues', 'issue_comment'],
            config: {
                url: args.webhookUrl,
                content_type: 'json',
                secret: args.secret,
            },
        },
        {
            headers: {
                Authorization: `Bearer ${args.accessToken}`,
            },
        },
    );
    return { id: res.data.id };
}

export async function deleteGiteaWebhook(args: GiteaDeleteWebhookArgs): Promise<void> {
    await providerHttp.delete(`${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks/${encodeURIComponent(args.webhookId)}`, {
        headers: {
            Authorization: `Bearer ${args.accessToken}`,
        },
    });
}

export function verifyGiteaWebhookSignature(args: GiteaVerifyWebhookSignatureArgs): boolean {
    const expected = createHmac('sha256', args.secret).update(args.rawBody).digest('hex');
    try {
        return timingSafeEqual(Buffer.from(args.signature), Buffer.from(expected));
    } catch {
        return false;
    }
}

export async function updateGiteaIssueState(args: GiteaUpdateIssueStateArgs): Promise<void> {
    await providerHttp.patch(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/${Number(args.issueNumber)}`,
        { state: args.state },
        {
            headers: {
                Authorization: `Bearer ${args.accessToken}`,
            },
        },
    );
}


function giteaHeaders(accessToken: string) {
    return { Authorization: `Bearer ${accessToken}` };
}

export async function fetchGiteaIssueComments(args: ProviderIssueCommentsArgs): Promise<GiteaRawComment[]> {
    const res = await providerHttp.get<GiteaRawComment[]>(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/${Number(args.issueNumber)}/comments`,
        { headers: giteaHeaders(args.accessToken), ...(args.since ? { params: { since: args.since } } : {}) },
    );
    return Array.isArray(res.data) ? res.data : [];
}

export async function fetchGiteaIssueComment(args: ProviderRepoCommentArgs): Promise<GiteaRawComment> {
    const res = await providerHttp.get<GiteaRawComment>(`${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`, {
        headers: giteaHeaders(args.accessToken),
    });
    return res.data;
}

export async function createGiteaIssueComment(args: ProviderCreateCommentArgs): Promise<GiteaRawComment> {
    const res = await providerHttp.post<GiteaRawComment>(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/${Number(args.issueNumber)}/comments`,
        { body: args.body },
        { headers: giteaHeaders(args.accessToken) },
    );
    return res.data;
}

export async function updateGiteaIssueComment(args: ProviderUpdateCommentArgs): Promise<void> {
    await providerHttp.patch(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`,
        { body: args.body },
        { headers: giteaHeaders(args.accessToken) },
    );
}

export async function deleteGiteaIssueComment(args: ProviderRepoCommentArgs): Promise<void> {
    await providerHttp.delete(`${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`, {
        headers: giteaHeaders(args.accessToken),
    });
}

export async function fetchGiteaRepo(args: ProviderRepoArgs): Promise<GiteaRawRepo> {
    const res = await providerHttp.get<GiteaRawRepo>(`${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}`, { headers: giteaHeaders(args.accessToken) });
    return res.data;
}

// Only the event list changes; without config the hook keeps its URL and secret
export async function updateGiteaWebhookEvents(args: ProviderRepoWebhookArgs): Promise<void> {
    await providerHttp.patch(
        `${GITEA_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks/${encodeURIComponent(args.webhookId)}`,
        { events: ['issues', 'issue_comment'] },
        { headers: giteaHeaders(args.accessToken) },
    );
}
