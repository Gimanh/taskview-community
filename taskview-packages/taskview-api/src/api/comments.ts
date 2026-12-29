import TvApiBase from './base';
import type { AppResponse } from './base.types';
import type {
    TvComment,
    TvCommentCreateArgs,
    TvCommentListArgs,
    TvCommentMentionable,
    TvCommentPage,
    TvCommentDecision,
    TvCommentDecisionArgs,
    TvCommentPin,
    TvCommentPinArgs,
    TvCommentTaskState,
    TvCommentTaskStateArgs,
    TvCommentUpdateArgs,
    TvCommentsConfig,
    TvTaskCommentsExternal,
    TvTaskCommentsSyncResult,
} from './comments.types';

export default class TvCommentsApi extends TvApiBase {
    protected moduleUrl = '/module/comments';

    public async config() {
        return this.request(this.$axios.get<AppResponse<TvCommentsConfig>>(`${this.moduleUrl}/config`));
    }

    public async list(args: TvCommentListArgs) {
        const params = new URLSearchParams();
        if (args.beforeId) params.set('beforeId', String(args.beforeId));
        if (args.afterId) params.set('afterId', String(args.afterId));
        if (args.aroundId) params.set('aroundId', String(args.aroundId));
        if (args.limit) params.set('limit', String(args.limit));
        const query = params.toString();
        return this.request(
            this.$axios.get<AppResponse<TvCommentPage>>(`${this.moduleUrl}/task/${args.taskId}${query ? `?${query}` : ''}`)
        );
    }

    public async getById(commentId: number) {
        return this.request(this.$axios.get<AppResponse<TvComment>>(`${this.moduleUrl}/${commentId}`));
    }

    public async create(args: TvCommentCreateArgs) {
        return this.request(
            this.$axios.post<AppResponse<TvComment>>(`${this.moduleUrl}/task/${args.taskId}`, {
                body: args.body,
                parentId: args.parentId ?? null,
                fileIds: args.fileIds ?? [],
                ...(args.postExternal ? { postExternal: true } : {}),
            })
        );
    }

    public async update(args: TvCommentUpdateArgs) {
        return this.request(
            this.$axios.patch<AppResponse<TvComment>>(`${this.moduleUrl}/${args.commentId}`, {
                body: args.body,
                ...(args.fileIds ? { fileIds: args.fileIds } : {}),
            })
        );
    }

    public async remove(commentId: number) {
        return this.request(this.$axios.delete<AppResponse<null>>(`${this.moduleUrl}/${commentId}`));
    }

    public async pinned(taskId: number) {
        return this.request(this.$axios.get<AppResponse<TvComment[]>>(`${this.moduleUrl}/task/${taskId}/pinned`));
    }

    public async setPinned(args: TvCommentPinArgs) {
        return this.request(
            this.$axios.put<AppResponse<TvCommentPin>>(`${this.moduleUrl}/${args.commentId}/pin`, { pinned: args.pinned })
        );
    }

    public async decisions(taskId: number) {
        return this.request(this.$axios.get<AppResponse<TvComment[]>>(`${this.moduleUrl}/task/${taskId}/decisions`));
    }

    public async setDecision(args: TvCommentDecisionArgs) {
        return this.request(
            this.$axios.put<AppResponse<TvCommentDecision>>(`${this.moduleUrl}/${args.commentId}/decision`, { decided: args.decided })
        );
    }

    public async taskState(taskId: number) {
        return this.request(this.$axios.get<AppResponse<TvCommentTaskState>>(`${this.moduleUrl}/task/${taskId}/state`));
    }

    public async setTaskState(args: TvCommentTaskStateArgs) {
        return this.request(
            this.$axios.put<AppResponse<TvCommentTaskState>>(`${this.moduleUrl}/task/${args.taskId}/state`, {
                ...(args.read ? { read: true } : {}),
                ...(args.following !== undefined ? { following: args.following } : {}),
            })
        );
    }

    public async external(taskId: number) {
        return this.request(
            this.$axios.get<AppResponse<TvTaskCommentsExternal | null>>(`${this.moduleUrl}/task/${taskId}/external`)
        );
    }

    public async syncExternal(taskId: number) {
        return this.request(
            this.$axios.post<AppResponse<TvTaskCommentsSyncResult>>(`${this.moduleUrl}/task/${taskId}/external/sync`)
        );
    }

    public async retryExternal(commentId: number) {
        return this.request(this.$axios.post<AppResponse<TvComment>>(`${this.moduleUrl}/${commentId}/external/retry`));
    }

    public async mentionable(taskId: number) {
        return this.request(this.$axios.get<AppResponse<TvCommentMentionable[]>>(`${this.moduleUrl}/task/${taskId}/mentionable`));
    }
}
