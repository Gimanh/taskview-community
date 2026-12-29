import type { Dispatcher } from '../../core/Dispatcher';
import { getJobQueue } from '../../core/JobQueue';
import { IntegrationsCommentOutbound } from './IntegrationsCommentOutbound';
import { IntegrationsCommentSyncJob } from './IntegrationsCommentSyncJob';
import {
    INTEGRATIONS_COMMENT_OUTBOUND_QUEUE,
    INTEGRATIONS_COMMENT_SYNC_EXPIRE_SECONDS,
    INTEGRATIONS_COMMENT_SYNC_QUEUE,
    type IntegrationsOutboundJobData,
    type IntegrationsSyncJobData,
} from './types';

export class IntegrationsDispatcher implements Dispatcher {
    static readonly WORKERS_ENV = 'INTEGRATIONS_COMMENT_WORKERS';

    register(): void {}

    async registerWorkers(): Promise<void> {
        const boss = getJobQueue();
        // The runner schedules its own retries with backoff
        await boss.createQueue(INTEGRATIONS_COMMENT_OUTBOUND_QUEUE, { retryLimit: 0 });
        // A run killed by a restart expires and is retried once; its cursor makes the retry resume
        await boss.createQueue(INTEGRATIONS_COMMENT_SYNC_QUEUE, { retryLimit: 1, expireInSeconds: INTEGRATIONS_COMMENT_SYNC_EXPIRE_SECONDS });
        // Queues exist either way; only the workers can be left out, for processes that share a database and must not take each other's jobs
        if (process.env[IntegrationsDispatcher.WORKERS_ENV] === 'off') return;

        await boss.work<IntegrationsOutboundJobData>(INTEGRATIONS_COMMENT_OUTBOUND_QUEUE, async ([job]) => {
            await IntegrationsCommentOutbound.run(job.data.commentId);
        });
        await boss.work<IntegrationsSyncJobData>(INTEGRATIONS_COMMENT_SYNC_QUEUE, async ([job]) => {
            await new IntegrationsCommentSyncJob().run({ integrationId: job.data.integrationId, runStartedAt: job.data.runStartedAt });
        });
    }
}
