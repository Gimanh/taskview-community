import type { Request, Response } from 'express';
import type { RedisClient } from '../RedisClient.types';
import type { RateLimiterAbstract, RateLimiterRes } from 'rate-limiter-flexible';
import type { RATE_LIMITS } from './rate-limit.config';

export type RateLimitMode = 'enforce' | 'report' | 'off';

/** One limit: the variable that sets it, its value when the variable is not set and its window */
export type RateLimitDefinition = {
    env: string;
    fallback: number;
    windowSeconds: number;
    /** whom it counts, for the line the API logs on start */
    counts: string;
};

export type RateLimitScope = keyof typeof RATE_LIMITS;

export type RateLimitConfig = {
    mode: RateLimitMode;
    /** requests (points) per window for one key of the scope */
    limits: Record<RateLimitScope, number>;
    windows: Record<RateLimitScope, number>;
    keyPrefix: string;
    /** API worker processes; a limit kept in process memory is divided between them */
    workers: number;
    redisUrl: string | null;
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

export type RateLimitRouteKeyArgs = {
    req: Request;
    res: Response;
};

/**
 * A limit of some routes. instead: the request counts against this key rather than against its address, for a caller
 * the app itself does not know (a calendar link, a portal customer); also: it counts against this key as well
 */
export type RateLimitRouteRule = {
    /** every method when not given */
    methods?: readonly string[];
    /** paths that match exactly */
    paths?: readonly string[];
    /** every path below it */
    prefix?: string;
    scope: Exclude<RateLimitScope, 'ip'>;
    counts: 'instead' | 'also';
    /** null: the rule does not apply to this request */
    keyOf: (args: RateLimitRouteKeyArgs) => string | null | Promise<string | null>;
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
    limit: RateLimitDefinition;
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
