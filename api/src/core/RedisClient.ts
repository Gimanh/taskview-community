import { createClient } from 'redis';
import { $logger } from '../modules/logget';
import { REDIS_RECONNECT_MAX_DELAY_MS, REDIS_RECONNECT_STEP_MS } from './rate-limit/rate-limit.config';
import type { RedisClient } from './RedisClient.types';

let client: RedisClient | null | undefined;

export function getRedisClient(): RedisClient | null {
    if (client !== undefined) return client;

    const url = process.env.REDIS_URL?.trim();
    if (!url) {
        client = null;
        return client;
    }

    client = createClient({
        url,
        disableOfflineQueue: true,
        socket: { reconnectStrategy: (attempt) => Math.min((attempt + 1) * REDIS_RECONNECT_STEP_MS, REDIS_RECONNECT_MAX_DELAY_MS) },
    });
    let reported = false;
    client.on('error', (error: Error) => {
        if (reported) return;
        reported = true;
        $logger.error(error, '[redis] connection error');
        console.error(`[redis] connection error: ${error.message}`);
    });
    client.on('ready', () => {
        if (reported) console.log('[redis] connection restored');
        reported = false;
    });
    client.connect().catch(() => undefined);
    return client;
}
