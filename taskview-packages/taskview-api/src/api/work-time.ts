import TvApiBase from './base';
import type { AppResponse } from '@/api/base.types';
import type {
    WorkTimeArgCreateSession,
    WorkTimeArgDeleteSession,
    WorkTimeArgFetchSessions,
    WorkTimeArgMonth,
    WorkTimeArgOrganization,
    WorkTimeArgUpdateSession,
    WorkTimeArgUpdateSettings,
    WorkTimeMonth,
    WorkTimeSession,
    WorkTimeSettings,
    WorkTimeStatus,
} from './work-time.types';

export default class TvWorkTimeApi extends TvApiBase {
    protected moduleUrl = '/module/work-time';

    private orgUrl(organizationId: number) {
        return `${this.moduleUrl}/orgs/${organizationId}`;
    }

    public async fetchSettings(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.get<AppResponse<WorkTimeSettings>>(`${this.orgUrl(args.organizationId)}/settings`));
    }

    public async updateSettings(args: WorkTimeArgUpdateSettings) {
        return this.request(
            this.$axios.patch<AppResponse<WorkTimeSettings>>(`${this.orgUrl(args.organizationId)}/settings`, { enabled: args.enabled })
        );
    }

    public async fetchStatus(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.get<AppResponse<WorkTimeStatus>>(`${this.orgUrl(args.organizationId)}/status`));
    }

    public async clockIn(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.post<AppResponse<WorkTimeStatus>>(`${this.orgUrl(args.organizationId)}/clock-in`));
    }

    public async startBreak(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.post<AppResponse<WorkTimeStatus>>(`${this.orgUrl(args.organizationId)}/break/start`));
    }

    public async endBreak(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.post<AppResponse<WorkTimeStatus>>(`${this.orgUrl(args.organizationId)}/break/end`));
    }

    public async clockOut(args: WorkTimeArgOrganization) {
        return this.request(this.$axios.post<AppResponse<WorkTimeStatus>>(`${this.orgUrl(args.organizationId)}/clock-out`));
    }

    public async fetchSessions(args: WorkTimeArgFetchSessions) {
        return this.request(
            this.$axios.get<AppResponse<WorkTimeSession[]>>(`${this.orgUrl(args.organizationId)}/sessions`, {
                params: { from: args.from, to: args.to },
            })
        );
    }

    public async createSession(args: WorkTimeArgCreateSession) {
        const { organizationId, ...body } = args;
        return this.request(this.$axios.post<AppResponse<WorkTimeSession>>(`${this.orgUrl(organizationId)}/sessions`, body));
    }

    public async updateSession(args: WorkTimeArgUpdateSession) {
        const { organizationId, sessionId, ...body } = args;
        return this.request(
            this.$axios.patch<AppResponse<WorkTimeSession>>(`${this.orgUrl(organizationId)}/sessions/${sessionId}`, body)
        );
    }

    public async deleteSession(args: WorkTimeArgDeleteSession) {
        return this.request(
            this.$axios.delete<AppResponse<{ deleted: boolean }>>(`${this.orgUrl(args.organizationId)}/sessions/${args.sessionId}`)
        );
    }

    public async fetchMonth(args: WorkTimeArgMonth) {
        return this.request(
            this.$axios.get<AppResponse<WorkTimeMonth>>(`${this.orgUrl(args.organizationId)}/month`, {
                params: { month: args.month, timezone: args.timezone },
            })
        );
    }

    public async exportCsv(args: WorkTimeArgMonth): Promise<Blob> {
        const res = await this.$axios.get<Blob>(`${this.orgUrl(args.organizationId)}/export.csv`, {
            params: { month: args.month, timezone: args.timezone },
            responseType: 'blob',
        });
        return res.data;
    }
}
