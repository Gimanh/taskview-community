import type { IntegrationCommentSyncReasonDb, IntegrationsSchemaTypeForSelect } from 'taskview-db-schemas';
import { getJobQueue } from '../../core/JobQueue';
import { $logger } from '../../modules/logget';
import { IntegrationsIssueReconciler } from './IntegrationsIssueReconciler';
import { IntegrationsProviderAccess } from './IntegrationsProviderAccess';
import { IntegrationsRepository } from './IntegrationsRepository';
import {
    INTEGRATIONS_COMMENT_SYNC_QUEUE,
    type IntegrationsJobContinueArgs,
    type IntegrationsJobFinishArgs,
    type IntegrationsJobProgress,
    type IntegrationsJobRecordArgs,
    type IntegrationsReconcileResult,
    type IntegrationsSyncComments,
    type IntegrationsSyncJobData,
    type IntegrationsSyncJobEnqueueArgs,
} from './types';

export class IntegrationsCommentSyncJob {
    static readonly RUN_MS = 4 * 60 * 1000;
    static readonly RUN_REQUESTS = 300;
    static readonly CONTINUE_AFTER_SECONDS = 5;
    static readonly MAX_RATE_LIMIT_WAIT_SECONDS = 60 * 60;
    static readonly MAX_TOTAL_MS = 6 * 60 * 60 * 1000;
    static readonly ACTIVE_CHECK_EVERY = 10;
    private static readonly BATCH = 50;

    private readonly repository = new IntegrationsRepository();
    private readonly reconciler = new IntegrationsIssueReconciler();

    static async enqueue(args: IntegrationsSyncJobEnqueueArgs): Promise<void> {
        await getJobQueue().send(
            INTEGRATIONS_COMMENT_SYNC_QUEUE,
            { integrationId: args.integrationId, runStartedAt: args.runStartedAt },
            args.startAfter ? { startAfter: args.startAfter } : {},
        );
    }

    async start(integration: IntegrationsSchemaTypeForSelect): Promise<IntegrationsSyncComments> {
        const issuesTotal = await this.repository.countMappings(integration.id);
        const startedAt = await this.repository.startCommentSync({ integrationId: integration.id, issuesTotal });
        if (!startedAt) return 'already_running';
        await IntegrationsCommentSyncJob.enqueue({ integrationId: integration.id, runStartedAt: startedAt.toISOString() });
        return 'started';
    }

    async run(data: IntegrationsSyncJobData): Promise<void> {
        const loaded = await this.repository.fetchById(data.integrationId);
        const startedAt = loaded?.commentsSyncStartedAt;
        if (!loaded || !startedAt || startedAt.toISOString() !== data.runStartedAt || loaded.commentsSyncState !== 'running') return;
        if (!(await this.repository.claimCommentSyncRun({ integrationId: loaded.id, runStartedAt: startedAt }))) return;
        let integration: IntegrationsSchemaTypeForSelect = loaded;

        const progress: IntegrationsJobProgress = {
            cursor: integration.commentsSyncCursor,
            result: integration.commentsSyncResult ?? { issuesDone: 0, issuesTotal: 0, imported: 0, updated: 0, deleted: 0, skippedIssues: 0, reason: null },
        };
        const finish = (state: IntegrationsJobFinishArgs['state'], reason: IntegrationCommentSyncReasonDb | null) =>
            this.finish({ data, runStartedAt: startedAt, progress, state, reason });
        const pause = (seconds: number) => this.continueLater({ data, runStartedAt: startedAt, progress, seconds });
        if (!integration.isActive) return finish('failed', 'interrupted');

        const budget = { deadline: Date.now() + IntegrationsCommentSyncJob.RUN_MS, maxRequests: IntegrationsCommentSyncJob.RUN_REQUESTS };
        const access = new IntegrationsProviderAccess();
        let accessToken = await access.getAccessToken(integration);
        let requests = access.requests;
        if (!accessToken) return finish('failed', 'no_access');
        let tokenRenewed = false;
        let handled = 0;
        let skippedReason: IntegrationCommentSyncReasonDb | null = progress.result.reason;

        while (true) {
            const mappings = await this.repository.fetchJobMappings({
                integrationId: integration.id,
                projectId: integration.projectId,
                afterIssueNumber: progress.cursor,
                limit: IntegrationsCommentSyncJob.BATCH,
            });
            if (mappings.length === 0) break;

            for (const mapping of mappings) {
                if (Date.now() >= budget.deadline || requests >= budget.maxRequests) return pause(IntegrationsCommentSyncJob.CONTINUE_AFTER_SECONDS);
                if (handled > 0 && handled % IntegrationsCommentSyncJob.ACTIVE_CHECK_EVERY === 0) {
                    const current = await this.repository.fetchById(integration.id);
                    if (!current?.isActive) return finish('failed', 'interrupted');
                }
                handled++;

                const claimed = await this.repository.claimReconcile({ mappingId: mapping.id, kind: 'job' });
                if (claimed) {
                    let outcome: IntegrationsReconcileResult;
                    try {
                        outcome = await this.reconciler.reconcile({
                            integration,
                            mapping,
                            accessToken,
                            budget: { deadline: budget.deadline, maxRequests: budget.maxRequests - requests },
                        });
                        requests += outcome.requests;
                        if (outcome.tokenRejected && !tokenRenewed) {
                            tokenRenewed = true;
                            const renewal = new IntegrationsProviderAccess();
                            const renewed = await renewal.renewAccessToken(integration.id);
                            requests += renewal.requests;
                            if (renewed) {
                                integration = renewed.integration;
                                accessToken = renewed.accessToken;
                                outcome = await this.reconciler.reconcile({
                                    integration,
                                    mapping,
                                    accessToken,
                                    budget: { deadline: budget.deadline, maxRequests: budget.maxRequests - requests },
                                });
                                requests += outcome.requests;
                            }
                        }
                    } finally {
                        await this.repository.releaseReconcile(mapping.id);
                    }
                    progress.result.imported += outcome.imported;
                    progress.result.updated += outcome.updated;
                    progress.result.deleted += outcome.deleted;

                    if (outcome.reason === 'rate_limited') {
                        if (Date.now() - startedAt.getTime() > IntegrationsCommentSyncJob.MAX_TOTAL_MS) return finish('partial', 'rate_limited');
                        const wait = Math.min(
                            Math.max(outcome.retryAfterSeconds ?? 60, IntegrationsCommentSyncJob.CONTINUE_AFTER_SECONDS),
                            IntegrationsCommentSyncJob.MAX_RATE_LIMIT_WAIT_SECONDS,
                        );
                        return pause(wait);
                    }
                    if (outcome.reason === 'budget_exceeded') return pause(IntegrationsCommentSyncJob.CONTINUE_AFTER_SECONDS);
                    if (outcome.stopKind === 'not_found') {
                        progress.result.skippedIssues++;
                        skippedReason = 'provider_error';
                    } else if (outcome.stopKind === 'no_access') {
                        return finish('failed', 'no_access');
                    } else if (outcome.status !== 'done') {
                        progress.result.skippedIssues++;
                        skippedReason = outcome.reason;
                    }
                }

                progress.cursor = mapping.issueNumber;
                progress.result.issuesDone++;
                progress.result.reason = skippedReason;
                if (!(await this.record({ data, runStartedAt: startedAt, progress }))) return;
            }
        }

        return finish(progress.result.skippedIssues > 0 ? 'partial' : 'done', skippedReason);
    }

    private async record(args: IntegrationsJobRecordArgs): Promise<boolean> {
        return this.repository.recordCommentSyncProgress({
            integrationId: args.data.integrationId,
            runStartedAt: args.runStartedAt,
            cursor: args.progress.cursor,
            result: args.progress.result,
            resumeInSeconds: args.resumeInSeconds,
        });
    }

    // The run's lease moves to the resume time first, so the queued continuation finds it free and nothing else does
    private async continueLater(args: IntegrationsJobContinueArgs): Promise<void> {
        const recorded = await this.record({ data: args.data, runStartedAt: args.runStartedAt, progress: args.progress, resumeInSeconds: args.seconds });
        if (!recorded) return;
        await IntegrationsCommentSyncJob.enqueue({ integrationId: args.data.integrationId, runStartedAt: args.data.runStartedAt, startAfter: args.seconds });
    }

    private async finish(args: IntegrationsJobFinishArgs): Promise<void> {
        await this.repository.finishCommentSync({
            integrationId: args.data.integrationId,
            runStartedAt: args.runStartedAt,
            state: args.state,
            result: { ...args.progress.result, reason: args.reason },
        });
        $logger.info({ integrationId: args.data.integrationId, state: args.state, reason: args.reason }, '[integrations] comment sync finished');
    }
}
