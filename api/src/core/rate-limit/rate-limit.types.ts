import type { Request, Response } from 'express';
import type { RedisClient } from '../RedisClient.types';
import type { RateLimiterAbstract, RateLimiterRes } from 'rate-limiter-flexible';

export type RateLimitMode = 'enforce' | 'report' | 'off';

/** ip: every request before authentication; the others: who the request turned out to be from, feed: a calendar subscription link */
export type RateLimitScope = 'ip' | 'anonymous' | 'user' | 'token' | 'feed';

export type RateLimitConfig = {
    mode: RateLimitMode;
    /** requests (points) per window for one key of the scope */
    limits: Record<RateLimitScope, number>;
    windowSeconds: number;
    keyPrefix: string;
    /** API worker processes; a limit kept in process memory is divided between them */
    workers: number;
    redisUrl: string | null;
};

export type RateLimitEnvNumber = {
    name: string;
    fallback: number;
};

export type RateLimiterArgs = {
    config: RateLimitConfig;
    /** null: no Redis, every worker counts for itself */
    redis: RedisClient | null;
};

export type RateLimitConsumeArgs = {
    scope: RateLimitScope;
    key: string;
    cost: number;
};

export type RateLimitDecision = {
    allowed: boolean;
    limit: number;
    remaining: number;
    /** seconds until the window of this key starts over */
    resetSeconds: number;
    /** the request that took the key over its limit, as opposed to the ones rejected after it */
    firstOverLimit: boolean;
};

export type RateLimitCaller = {
    scope: Exclude<RateLimitScope, 'ip'>;
    key: string;
};

export type RateLimitCheckArgs = {
    caller: Pick<RateLimitConsumeArgs, 'scope' | 'key'>;
    cost: number;
    req: Request;
    res: Response;
};

export type RateLimitCostRule = {
    method: string;
    path: string;
    cost: (req: Request) => number;
};

export type RateLimitRejectionArgs = {
    scope: RateLimitScope;
    key: string;
    decision: RateLimitDecision;
    req: Request;
    res: Response;
};

export type RateLimitHeadersArgs = {
    res: Response;
    decision: RateLimitDecision;
};

export type RateLimitEnvReadArgs = {
    env: NodeJS.ProcessEnv;
    limit: RateLimitEnvNumber;
};

export type RateLimitSharedBuildArgs = {
    scope: RateLimitScope;
    redis: RedisClient;
};

/** A counter and the limit it enforces: the whole limit in Redis, the share of one worker in memory */
export type RateLimitCounter = {
    limiter: RateLimiterAbstract;
    limit: number;
};

export type RateLimitTakeArgs = {
    counter: RateLimitCounter;
    key: string;
    cost: number;
};

export type RateLimitDecisionArgs = {
    result: RateLimiterRes;
    limit: number;
    allowed: boolean;
    cost: number;
};

export type RateLimitOverLimitNoteArgs = {
    scope: RateLimitScope;
    key: string;
    resetSeconds: number;
};
