import type { RateLimiter } from '../RateLimiter';
import type { RateLimitMode, RateLimitScope } from '../rate-limit.types';

export type RateLimiterSpecWorkerArgs = {
    limit?: number;
    mode?: RateLimitMode;
    workers?: number;
    windowSeconds?: number;
    windowsOfScopes?: Partial<Record<RateLimitScope, number>>;
    /** false: a worker started without REDIS_URL */
    withRedis?: boolean;
    /** a Redis address nothing listens on */
    deadRedis?: boolean;
    /** another address of the test Redis, e.g. the one of a proxy */
    redisUrl?: string;
};

export type RateLimiterSpecHitArgs = {
    key: string;
    times: number;
};

export type RateLimiterSpecApplication = {
    (args?: RateLimiterSpecWorkerArgs): Promise<RateLimiter>;
    keyPrefix: string;
};

/** A TCP proxy in front of Redis that can stop passing data while keeping the connections open */
export type RateLimiterSpecFrozenRedis = {
    url: string;
    freeze: () => void;
    /** passes on what was held back and everything after it */
    thaw: () => void;
    close: () => void;
};
