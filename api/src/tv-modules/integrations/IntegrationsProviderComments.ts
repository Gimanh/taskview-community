import { IntegrationsProviderError } from './IntegrationsProviderError';
import {
    createGiteaIssueComment,
    deleteGiteaIssueComment,
    fetchGiteaIssueComment,
    fetchGiteaIssueComments,
    updateGiteaIssueComment,
} from './providers/gitea.provider';
import {
    createGitHubIssueComment,
    deleteGitHubIssueComment,
    fetchGitHubIssueComment,
    fetchGitHubIssueComments,
    updateGitHubIssueComment,
} from './providers/github.provider';
import {
    createGitLabIssueNote,
    deleteGitLabIssueNote,
    fetchGitLabIssue,
    fetchGitLabIssueNote,
    fetchGitLabIssueNotes,
    updateGitLabIssueNote,
} from './providers/gitlab.provider';
import type {
    GitHubRawComment,
    GitLabRawNote,
    IntegrationsCommentTarget,
    IntegrationsProviderComment,
    IntegrationsProviderCommentInput,
    IntegrationsProviderPage,
    IntegrationsProviderUpdateArgs,
} from './types';

export class IntegrationsProviderComments {
    static readonly PAGE_SIZE = 100;
    private static readonly COMMENT_ID = /^[1-9]\d{0,19}$/;

    requests = 0;
    private readonly target: IntegrationsCommentTarget;

    constructor(target: IntegrationsCommentTarget) {
        this.target = target;
    }

    // Gitea lists every comment in its one response, so only its first page holds anything
    get paged(): boolean {
        return this.target.integration.provider !== 'gitea';
    }

    async listPage(page: number): Promise<IntegrationsProviderPage> {
        if (!this.paged && page > 1) return { comments: [], size: 0 };
        const comments = await this.call(async () => {
            const { provider } = this.target.integration;
            if (provider === 'gitlab') return (await fetchGitLabIssueNotes({ ...this.gitlabIssue(), page })).map((note) => this.fromGitLab(note));
            const raw = provider === 'gitea' ? await fetchGiteaIssueComments(this.repoIssue()) : await fetchGitHubIssueComments({ ...this.repoIssue(), page });
            return raw.map((comment) => this.fromGitHubOrGitea(comment));
        });
        return { comments: comments.filter((comment): comment is IntegrationsProviderComment => comment !== null), size: comments.length };
    }

    async recent(since: Date): Promise<IntegrationsProviderComment[]> {
        const comments = await this.call(async () => {
            const { provider } = this.target.integration;
            if (provider === 'gitlab') return (await fetchGitLabIssueNotes({ ...this.gitlabIssue(), newestFirst: true })).map((note) => this.fromGitLab(note));
            const args = { ...this.repoIssue(), since: since.toISOString() };
            const raw = provider === 'gitea' ? await fetchGiteaIssueComments(args) : await fetchGitHubIssueComments(args);
            return raw.map((comment) => this.fromGitHubOrGitea(comment));
        });
        return comments.filter((comment): comment is IntegrationsProviderComment => comment !== null);
    }

    async get(commentId: string): Promise<IntegrationsProviderComment | null> {
        this.checkId(commentId);
        try {
            return await this.call(async () => {
                const { provider } = this.target.integration;
                if (provider === 'gitlab') return this.fromGitLab(await fetchGitLabIssueNote({ ...this.gitlabIssue(), noteId: commentId }));
                const args = { ...this.repo(), commentId };
                return this.fromGitHubOrGitea(provider === 'gitea' ? await fetchGiteaIssueComment(args) : await fetchGitHubIssueComment(args));
            });
        } catch (error) {
            if (error instanceof IntegrationsProviderError && error.kind === 'not_found') return null;
            throw error;
        }
    }

    async create(body: string): Promise<string> {
        const created = await this.call(async () => {
            const { provider } = this.target.integration;
            if (provider === 'gitlab') return createGitLabIssueNote({ ...this.gitlabIssue(), body });
            const args = { ...this.repoIssue(), body };
            return provider === 'gitea' ? createGiteaIssueComment(args) : createGitHubIssueComment(args);
        });
        const id = IntegrationsProviderComments.idOf(created?.id);
        if (!id) throw new IntegrationsProviderError({ kind: 'provider_error', status: null, retryAfterSeconds: null });
        return id;
    }

    async update(args: IntegrationsProviderUpdateArgs): Promise<boolean> {
        this.checkId(args.commentId);
        try {
            await this.call(async () => {
                const { provider } = this.target.integration;
                if (provider === 'gitlab') return updateGitLabIssueNote({ ...this.gitlabIssue(), noteId: args.commentId, body: args.body });
                const request = { ...this.repo(), commentId: args.commentId, body: args.body };
                return provider === 'gitea' ? updateGiteaIssueComment(request) : updateGitHubIssueComment(request);
            });
            return true;
        } catch (error) {
            if (error instanceof IntegrationsProviderError && error.kind === 'not_found') return false;
            throw error;
        }
    }

    async remove(commentId: string): Promise<void> {
        this.checkId(commentId);
        try {
            await this.call(async () => {
                const { provider } = this.target.integration;
                if (provider === 'gitlab') return deleteGitLabIssueNote({ ...this.gitlabIssue(), noteId: commentId });
                const args = { ...this.repo(), commentId };
                return provider === 'gitea' ? deleteGiteaIssueComment(args) : deleteGitHubIssueComment(args);
            });
        } catch (error) {
            if (error instanceof IntegrationsProviderError && error.kind === 'not_found') return;
            throw error;
        }
    }

    async issueIsConfidential(): Promise<boolean> {
        if (this.target.integration.provider !== 'gitlab') return false;
        const issue = await this.call(() => fetchGitLabIssue(this.gitlabIssue()));
        return issue?.confidential === true;
    }

    static idOf(raw: unknown): string | null {
        if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : null;
        if (typeof raw === 'string' && IntegrationsProviderComments.COMMENT_ID.test(raw)) return raw;
        return null;
    }

    static normalize(input: IntegrationsProviderCommentInput): IntegrationsProviderComment | null {
        const id = IntegrationsProviderComments.idOf(input.id);
        if (!id) return null;
        if (!input.requireContent) {
            return { id, body: '', login: '', avatarUrl: null, createdAt: new Date(0), updatedAt: new Date(0), hidden: input.hidden };
        }
        if (typeof input.body !== 'string' || typeof input.login !== 'string') return null;
        const createdAt = IntegrationsProviderComments.dateOf(input.createdAt);
        const updatedAt = IntegrationsProviderComments.dateOf(input.updatedAt) ?? createdAt;
        if (!createdAt || !updatedAt) return null;
        return {
            id,
            body: input.body,
            login: input.login,
            avatarUrl: typeof input.avatarUrl === 'string' ? input.avatarUrl : null,
            createdAt,
            updatedAt,
            hidden: input.hidden,
        };
    }

    private static dateOf(raw: unknown): Date | null {
        if (typeof raw !== 'string' || raw.length > 64) return null;
        const date = new Date(raw);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    private fromGitHubOrGitea(raw: GitHubRawComment): IntegrationsProviderComment | null {
        return IntegrationsProviderComments.normalize({
            id: raw?.id,
            body: raw?.body ?? '',
            login: raw?.user?.login ?? '',
            avatarUrl: raw?.user?.avatar_url,
            createdAt: raw?.created_at,
            updatedAt: raw?.updated_at,
            hidden: false,
            requireContent: true,
        });
    }

    private fromGitLab(raw: GitLabRawNote): IntegrationsProviderComment | null {
        return IntegrationsProviderComments.normalize({
            id: raw?.id,
            body: raw?.body ?? '',
            login: raw?.author?.username ?? '',
            avatarUrl: raw?.author?.avatar_url,
            createdAt: raw?.created_at,
            updatedAt: raw?.updated_at,
            hidden: raw?.system === true || raw?.internal === true || raw?.confidential === true,
            requireContent: true,
        });
    }

    private async call<T>(request: () => Promise<T>): Promise<T> {
        this.requests++;
        try {
            return await request();
        } catch (error) {
            throw IntegrationsProviderError.from(error);
        }
    }

    private checkId(commentId: string): void {
        if (!IntegrationsProviderComments.COMMENT_ID.test(commentId)) {
            throw new IntegrationsProviderError({ kind: 'invalid', status: null, retryAfterSeconds: null });
        }
    }

    private repo() {
        return { accessToken: this.target.accessToken, repoFullName: this.target.integration.repoFullName ?? '' };
    }

    private repoIssue() {
        return { ...this.repo(), issueNumber: this.target.issueNumber };
    }

    private gitlabIssue() {
        const projectId = Number(this.target.integration.repoExternalId);
        if (!Number.isSafeInteger(projectId) || projectId <= 0) {
            throw new IntegrationsProviderError({ kind: 'no_access', status: null, retryAfterSeconds: null });
        }
        return { accessToken: this.target.accessToken, projectId, issueIid: this.target.issueNumber };
    }
}
