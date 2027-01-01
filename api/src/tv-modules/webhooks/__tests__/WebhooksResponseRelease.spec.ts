import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStallingReceiver } from '../../../utils/__tests__/stalling-receiver';
import type { StallingReceiver } from '../../../utils/__tests__/stalling-receiver.types';
import { WebhooksManager } from '../WebhooksManager';

vi.mock('../../../modules/db', () => ({
    Database: {
        getInstance: vi.fn(() => ({ dbDrizzle: {} })),
    },
}));

// cve-21: deliver() took the status and returned, leaving the response body unread. A receiver that never finishes
// the body kept the connection open until the 10 s timeout, long after the delivery was recorded.
describe('Webhook delivery releases the connection to the receiver', () => {
    const secret = 'a'.repeat(64);
    const payload = { event: 'webhook.test', data: {} };
    let receiver: StallingReceiver;

    beforeEach(() => {
        process.env.WEBHOOKS_ALLOW_PRIVATE_URLS = 'true';
    });

    afterEach(async () => {
        delete process.env.WEBHOOKS_ALLOW_PRIVATE_URLS;
        await receiver.close();
    });

    it.each([200, 500])('closes the connection right after a %i status whose body never ends', async (status) => {
        receiver = await startStallingReceiver(status);

        const result = await new WebhooksManager().deliver(receiver.url('/hook'), secret, payload);

        expect(result).toEqual({ success: status === 200, responseCode: status });
        expect(receiver.requests()).toBe(1);
        await expect.poll(() => receiver.openConnections(), { timeout: 1000 }).toBe(0);
    });
});
