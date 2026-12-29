import { providerHttp } from './provider-http';
import { createHmac, timingSafeEqual } from 'crypto';
import type {
    GitHubDeleteWebhookArgs,
    GitHubRawComment,
    GitHubRawRepo,
    GitHubRawWebhook,
    GitHubUpdateWebhookArgs,
    ProviderCreateCommentArgs,
    ProviderIssueCommentsArgs,
    ProviderRepoArgs,
    ProviderRepoCommentArgs,
    ProviderRepoWebhookArgs,
    ProviderUpdateCommentArgs,
} from '../types';
import { repoApiPath } from '../integrations.utils';

export const GITHUB_BASE_URL = process.env.GITHUB_BASE_URL || 'https://github.com';
export const GITHUB_API_URL = process.env.GITHUB_API_URL || 'https://api.github.com';
const GITHUB_OAUTH_URL = `${GITHUB_BASE_URL}/login/oauth/authorize`;
const GITHUB_TOKEN_URL = `${GITHUB_BASE_URL}/login/oauth/access_token`;

export type GitHubRepo = {
    id: number;
    full_name: string;
    name: string;
    private: boolean;
    description: string | null;
    html_url: string;
};

export type GitHubIssue = {
    number: number;
    title: string;
    body: string | null;
    state: 'open' | 'closed';
    html_url: string;
    pull_request?: unknown;
};

export function getGitHubOAuthUrl(state: string): string {
    const clientId = process.env.GITHUB_INTEGRATION_CLIENT_ID;
    const redirectUri = process.env.GITHUB_INTEGRATION_CALLBACK_URL;
    if (!clientId || !redirectUri) {
        throw new Error('GitHub integration OAuth is not configured');
    }
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'repo',
        state,
    });
    return `${GITHUB_OAUTH_URL}?${params.toString()}`;
}

export async function exchangeGitHubCode(code: string): Promise<string> {
    const res = await providerHttp.post<{ access_token: string; token_type: string }>(
        GITHUB_TOKEN_URL,
        {
            client_id: process.env.GITHUB_INTEGRATION_CLIENT_ID,
            client_secret: process.env.GITHUB_INTEGRATION_CLIENT_SECRET,
            code,
        },
        {
            headers: { Accept: 'application/json' },
        }
    );
    if (!res.data.access_token) {
        throw new Error('Failed to exchange GitHub code for token');
    }
    return res.data.access_token;
}

export async function fetchGitHubRepos(accessToken: string): Promise<GitHubRepo[]> {
    const repos: GitHubRepo[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
        const res = await providerHttp.get<GitHubRepo[]>(`${GITHUB_API_URL}/user/repos`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/vnd.github+json',
            },
            params: {
                per_page: perPage,
                page,
                sort: 'updated',
                direction: 'desc',
            },
        });
        repos.push(...res.data);
        if (res.data.length < perPage) break;
        page++;
    }

    return repos;
}

export async function fetchGitHubIssues(accessToken: string, repoFullName: string, since?: string): Promise<GitHubIssue[]> {
    const issues: GitHubIssue[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
        const res = await providerHttp.get<GitHubIssue[]>(`${GITHUB_API_URL}/repos/${repoApiPath(repoFullName)}/issues`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/vnd.github+json',
            },
            params: {
                state: 'all',
                per_page: perPage,
                page,
                sort: since ? 'updated' : 'created',
                direction: 'desc',
                ...(since ? { since } : {}),
            },
        });
        // GitHub API returns pull requests as issues too — filter them out
        const realIssues = res.data.filter((i) => !i.pull_request);
        issues.push(...realIssues);
        if (res.data.length < perPage) break;
        page++;
    }

    return issues;
}

export async function createGitHubWebhook(
    accessToken: string,
    repoFullName: string,
    webhookUrl: string,
    secret: string,
): Promise<{ id: number }> {
    const res = await providerHttp.post<{ id: number }>(
        `${GITHUB_API_URL}/repos/${repoApiPath(repoFullName)}/hooks`,
        {
            name: 'web',
            active: true,
            events: ['issues', 'issue_comment'],
            config: {
                url: webhookUrl,
                content_type: 'json',
                secret,
            },
        },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/vnd.github+json',
            },
        },
    );
    return { id: res.data.id };
}

export async function deleteGitHubWebhook(args: GitHubDeleteWebhookArgs): Promise<void> {
    await providerHttp.delete(`${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks/${encodeURIComponent(args.webhookId)}`, {
        headers: {
            Authorization: `Bearer ${args.accessToken}`,
            Accept: 'application/vnd.github+json',
        },
    });
}

export async function revokeGitHubOAuthToken(accessToken: string): Promise<void> {
    const clientId = process.env.GITHUB_INTEGRATION_CLIENT_ID;
    const clientSecret = process.env.GITHUB_INTEGRATION_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        throw new Error('GitHub integration OAuth is not configured');
    }
    await providerHttp.delete(`${GITHUB_API_URL}/applications/${encodeURIComponent(clientId)}/token`, {
        auth: { username: clientId, password: clientSecret },
        headers: { Accept: 'application/vnd.github+json' },
        data: { access_token: accessToken },
    });
}

export function verifyGitHubWebhookSignature(rawBody: Buffer, signature: string, secret: string): boolean {
    const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
    try {
        return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
        return false;
    }
}

export async function updateGitHubIssueState(
    accessToken: string,
    repoFullName: string,
    issueNumber: number,
    state: 'open' | 'closed',
): Promise<void> {
    await providerHttp.patch(
        `${GITHUB_API_URL}/repos/${repoApiPath(repoFullName)}/issues/${Number(issueNumber)}`,
        { state },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/vnd.github+json',
            },
        },
    );
}


function githubHeaders(accessToken: string) {
    return { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json' };
}

export async function fetchGitHubIssueComments(args: ProviderIssueCommentsArgs): Promise<GitHubRawComment[]> {
    const params = args.since ? { since: args.since, per_page: 100 } : { per_page: 100, page: args.page ?? 1 };
    const res = await providerHttp.get<GitHubRawComment[]>(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/${Number(args.issueNumber)}/comments`,
        { headers: githubHeaders(args.accessToken), params },
    );
    return Array.isArray(res.data) ? res.data : [];
}

export async function fetchGitHubIssueComment(args: ProviderRepoCommentArgs): Promise<GitHubRawComment> {
    const res = await providerHttp.get<GitHubRawComment>(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`,
        { headers: githubHeaders(args.accessToken) },
    );
    return res.data;
}

export async function createGitHubIssueComment(args: ProviderCreateCommentArgs): Promise<GitHubRawComment> {
    const res = await providerHttp.post<GitHubRawComment>(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/${Number(args.issueNumber)}/comments`,
        { body: args.body },
        { headers: githubHeaders(args.accessToken) },
    );
    return res.data;
}

export async function updateGitHubIssueComment(args: ProviderUpdateCommentArgs): Promise<void> {
    await providerHttp.patch(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`,
        { body: args.body },
        { headers: githubHeaders(args.accessToken) },
    );
}

export async function deleteGitHubIssueComment(args: ProviderRepoCommentArgs): Promise<void> {
    await providerHttp.delete(`${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/issues/comments/${args.commentId}`, {
        headers: githubHeaders(args.accessToken),
    });
}

export async function fetchGitHubRepo(args: ProviderRepoArgs): Promise<GitHubRawRepo> {
    const res = await providerHttp.get<GitHubRawRepo>(`${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}`, {
        headers: githubHeaders(args.accessToken),
    });
    return res.data;
}

export async function fetchGitHubWebhook(args: ProviderRepoWebhookArgs): Promise<GitHubRawWebhook> {
    const res = await providerHttp.get<GitHubRawWebhook>(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks/${encodeURIComponent(args.webhookId)}`,
        { headers: githubHeaders(args.accessToken) },
    );
    return res.data;
}

// The secret is sent again: GitHub drops it from a hook updated without it
export async function updateGitHubWebhookEvents(args: GitHubUpdateWebhookArgs): Promise<void> {
    await providerHttp.patch(
        `${GITHUB_API_URL}/repos/${repoApiPath(args.repoFullName)}/hooks/${encodeURIComponent(args.webhookId)}`,
        { config: { url: args.url, content_type: 'json', secret: args.secret }, add_events: ['issue_comment'] },
        { headers: githubHeaders(args.accessToken) },
    );
}
