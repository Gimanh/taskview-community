import { providerHttp } from './provider-http';
import jwt from 'jsonwebtoken';
import { GITHUB_API_URL, GITHUB_BASE_URL } from './github.provider';
import type {
    GitHubAppCachedEvents,
    GitHubAppCachedToken,
    GitHubAppConfig,
    GitHubAppFetchInstallationReposArgs,
    GitHubAppInstallationTokenArgs,
    GitHubAppRepoPermissions,
    GitHubAppRepoResponse,
    GitHubAppUserRepo,
} from '../types';

const GITHUB_APP_AUTHORIZE_URL = `${GITHUB_BASE_URL}/login/oauth/authorize`;
const GITHUB_APP_TOKEN_URL = `${GITHUB_BASE_URL}/login/oauth/access_token`;
const APP_JWT_BACKDATE_SECONDS = 60;
const APP_JWT_TTL_SECONDS = 540;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const PER_PAGE = 100;

const installationTokens = new Map<string, GitHubAppCachedToken>();
const INSTALLATION_EVENTS_TTL_MS = 10 * 60 * 1000;
const installationEvents = new Map<string, GitHubAppCachedEvents>();

function readGitHubAppConfig(): GitHubAppConfig | null {
    const config: GitHubAppConfig = {
        clientId: process.env.GITHUB_APP_CLIENT_ID ?? '',
        clientSecret: process.env.GITHUB_APP_CLIENT_SECRET ?? '',
        slug: process.env.GITHUB_APP_SLUG ?? '',
        privateKey: (process.env.GITHUB_APP_PRIVATE_KEY ?? '').trim().replace(/^["']|["']$/g, '').replace(/\\n/g, '\n'),
        webhookSecret: process.env.GITHUB_APP_WEBHOOK_SECRET ?? '',
        callbackUrl: process.env.GITHUB_APP_CALLBACK_URL ?? '',
    };
    return Object.values(config).every((value) => value.trim() !== '') ? config : null;
}

function requireGitHubAppConfig(): GitHubAppConfig {
    const config = readGitHubAppConfig();
    if (!config) {
        throw new Error('GitHub App integration is not configured');
    }
    return config;
}

export function isGitHubAppConfigured(): boolean {
    return readGitHubAppConfig() !== null;
}

export function getGitHubAppWebhookSecret(): string | null {
    return readGitHubAppConfig()?.webhookSecret ?? null;
}

export function getGitHubAppInstallUrl(): string | null {
    const config = readGitHubAppConfig();
    if (!config) return null;
    if (process.env.GITHUB_APP_INSTALL_URL) return process.env.GITHUB_APP_INSTALL_URL;
    const prefix = new URL(GITHUB_BASE_URL).hostname === 'github.com' ? 'apps' : 'github-apps';
    return `${GITHUB_BASE_URL}/${prefix}/${encodeURIComponent(config.slug)}/installations/new`;
}

export function getGitHubAppAuthorizeUrl(state: string): string {
    const config = requireGitHubAppConfig();
    const params = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.callbackUrl,
        state,
    });
    return `${GITHUB_APP_AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeGitHubAppCode(code: string): Promise<string> {
    const config = requireGitHubAppConfig();
    const res = await providerHttp.post<{ access_token?: string }>(
        GITHUB_APP_TOKEN_URL,
        {
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            redirect_uri: config.callbackUrl,
        },
        {
            headers: { Accept: 'application/json' },
        },
    );
    if (!res.data.access_token) {
        throw new Error('Failed to exchange GitHub App code for a user token');
    }
    return res.data.access_token;
}

export function createGitHubAppJwt(): string {
    const config = requireGitHubAppConfig();
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
        {
            iat: now - APP_JWT_BACKDATE_SECONDS,
            exp: now + APP_JWT_TTL_SECONDS,
            iss: config.clientId,
        },
        config.privateKey,
        { algorithm: 'RS256' },
    );
}

export async function getGitHubAppInstallationToken(args: GitHubAppInstallationTokenArgs): Promise<string> {
    const cacheKey = `${args.installationId}:${args.repositoryId}`;
    const cached = installationTokens.get(cacheKey);
    if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
        return cached.token;
    }

    const res = await providerHttp.post<{ token: string; expires_at: string }>(
        `${GITHUB_API_URL}/app/installations/${encodeURIComponent(args.installationId)}/access_tokens`,
        {
            repository_ids: [Number(args.repositoryId)],
            permissions: { issues: 'write', metadata: 'read' },
        },
        {
            headers: {
                Authorization: `Bearer ${createGitHubAppJwt()}`,
                Accept: 'application/vnd.github+json',
            },
        },
    );
    installationTokens.set(cacheKey, {
        token: res.data.token,
        expiresAt: new Date(res.data.expires_at).getTime(),
    });
    return res.data.token;
}

export function forgetGitHubAppInstallationTokens(installationId?: string): void {
    if (!installationId) {
        installationTokens.clear();
        return;
    }
    for (const key of installationTokens.keys()) {
        if (key.startsWith(`${installationId}:`)) {
            installationTokens.delete(key);
        }
    }
}

function canManageIssues(permissions?: GitHubAppRepoPermissions): boolean {
    return !!(permissions?.admin || permissions?.maintain || permissions?.push || permissions?.triage);
}

async function fetchGitHubAppUserInstallationIds(userAccessToken: string): Promise<string[]> {
    const ids: string[] = [];
    let page = 1;

    while (true) {
        const res = await providerHttp.get<{ installations: { id: number; suspended_at?: string | null }[] }>(
            `${GITHUB_API_URL}/user/installations`,
            {
                headers: {
                    Authorization: `Bearer ${userAccessToken}`,
                    Accept: 'application/vnd.github+json',
                },
                params: { per_page: PER_PAGE, page },
            },
        );
        const installations = res.data.installations ?? [];
        ids.push(...installations.filter((i) => !i.suspended_at).map((i) => String(i.id)));
        if (installations.length < PER_PAGE) break;
        page++;
    }

    return ids;
}

async function fetchGitHubAppInstallationRepos(args: GitHubAppFetchInstallationReposArgs): Promise<GitHubAppUserRepo[]> {
    const repos: GitHubAppUserRepo[] = [];
    let page = 1;

    while (true) {
        const res = await providerHttp.get<{ repositories: GitHubAppRepoResponse[] }>(
            `${GITHUB_API_URL}/user/installations/${encodeURIComponent(args.installationId)}/repositories`,
            {
                headers: {
                    Authorization: `Bearer ${args.userAccessToken}`,
                    Accept: 'application/vnd.github+json',
                },
                params: { per_page: PER_PAGE, page },
            },
        );
        const repositories = res.data.repositories ?? [];
        repos.push(...repositories.map((r) => ({
            id: r.id,
            full_name: r.full_name,
            name: r.name,
            private: r.private,
            description: r.description,
            html_url: r.html_url,
            installationId: args.installationId,
            canManageIssues: canManageIssues(r.permissions),
        })));
        if (repositories.length < PER_PAGE) break;
        page++;
    }

    return repos;
}

export async function fetchGitHubAppUserRepos(userAccessToken: string): Promise<GitHubAppUserRepo[]> {
    const repos: GitHubAppUserRepo[] = [];
    for (const installationId of await fetchGitHubAppUserInstallationIds(userAccessToken)) {
        repos.push(...await fetchGitHubAppInstallationRepos({ userAccessToken, installationId }));
    }
    return repos;
}


export async function fetchGitHubAppInstallationEvents(installationId: string): Promise<string[] | null> {
    const cached = installationEvents.get(installationId);
    if (cached && cached.expiresAt > Date.now()) return cached.events;
    try {
        const res = await providerHttp.get<{ events?: string[] }>(`${GITHUB_API_URL}/app/installations/${encodeURIComponent(installationId)}`, {
            headers: { Authorization: `Bearer ${createGitHubAppJwt()}`, Accept: 'application/vnd.github+json' },
        });
        const events = Array.isArray(res.data.events) ? res.data.events : [];
        installationEvents.set(installationId, { events, expiresAt: Date.now() + INSTALLATION_EVENTS_TTL_MS });
        return events;
    } catch (err: any) {
        if (err?.response?.status === 404) return null;
        throw err;
    }
}
