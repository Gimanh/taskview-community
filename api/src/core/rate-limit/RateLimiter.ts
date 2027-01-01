import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { $logger } from '../../modules/logget';
import type { RedisClient } from '../RedisClient.types';
import {
    RATE_LIMIT_OVER_LIMIT_MEMORY,
    RATE_LIMIT_REDIS_ERROR_LOG_INTERVAL_MS,
    RATE_LIMIT_REDIS_RETRY_AFTER_MS,
    RATE_LIMIT_REDIS_TIMEOUT_MS,
    RATE_LIMIT_SCOPES,
} from './rate-limit.config';
import type {
    RateLimitConfig,
    RateLimitConsumeArgs,
    RateLimitCounter,
    RateLimitDecision,
    RateLimitDecisionArgs,
    RateLimiterArgs,
    RateLimitOverLimitNoteArgs,
    RateLimitScope,
    RateLimitSharedBuildArgs,
    RateLimitTakeArgs,
} from './rate-limit.types';

export class RateLimiter {
    readonly config: RateLimitConfig;
    private readonly shared: Record<RateLimitScope, RateLimitCounter> | null;
    private readonly local: Record<RateLimitScope, RateLimitCounter>;
    private readonly redis: RedisClient | null;
    private readonly overLimitUntil = new Map<string, number>();
    private sharedSilent = false;
    private sharedRetryAt = 0;
    private sharedProbing = false;
    private sharedErrorLoggedAt = 0;

    constructor(args: RateLimiterArgs) {
        this.config = args.config;
        const redis = args.redis;
        this.redis = redis;
        this.local = this.perScope((scope) => this.buildLocal(scope));
        this.shared = redis ? this.perScope((scope) => this.buildShared({ scope, redis })) : null;
    }

    get enabled(): boolean {
        return this.config.mode !== 'off';
    }

    async consume(args: RateLimitConsumeArgs): Promise<RateLimitDecision> {
        try {
            const shared = await this.sharedCounter(args.scope);
            const decision = (shared && (await this.takeShared({ ...args, counter: shared }))) || (await this.take({ ...args, counter: this.local[args.scope] }));
            if (decision.allowed) return decision;
            // every refusal is remembered, also the ones that are not the first: the next refusal of this key may come
            // from the memory of the worker, where the count no longer tells which request crossed the limit
            const unseen = this.noteOverLimit({ ...args, resetSeconds: decision.resetSeconds });
            return { ...decision, firstOverLimit: decision.firstOverLimit && unseen };
        } catch (failure) {
            // never block a request because the counter itself failed
            $logger.error(failure, `[rate-limit] counter failed for ${args.scope}`);
            const limit = this.config.limits[args.scope];
            return { allowed: true, limit, remaining: limit, resetSeconds: this.windowOf(args.scope), firstOverLimit: false };
        }
    }

    private async sharedCounter(scope: RateLimitScope): Promise<RateLimitCounter | null> {
        if (!this.shared) return null;
        if (!this.sharedSilent) return this.shared[scope];
        if (this.sharedProbing || Date.now() < this.sharedRetryAt) return null;
        return (await this.probeShared()) ? this.shared[scope] : null;
    }

    private async probeShared(): Promise<boolean> {
        this.sharedProbing = true;
        try {
            const answer = await this.inTime(this.redis?.ping() ?? Promise.resolve(null));
            if (answer === null) {
                this.sharedRetryAt = Date.now() + RATE_LIMIT_REDIS_RETRY_AFTER_MS;
                return false;
            }
            this.sharedSilent = false;
            $logger.info('[rate-limit] Redis answers again, back to the shared count');
            return true;
        } catch {
            this.sharedRetryAt = Date.now() + RATE_LIMIT_REDIS_RETRY_AFTER_MS;
            return false;
        } finally {
            this.sharedProbing = false;
        }
    }

    private async takeShared(args: RateLimitTakeArgs): Promise<RateLimitDecision | null> {
        try {
            const decision = await this.inTime(this.take(args));
            if (decision === null) this.noteSharedSilent();
            return decision;
        } catch (failure) {
            this.noteSharedFailed(failure);
            return null;
        }
    }

    private async inTime<T>(answer: Promise<T>): Promise<T | null> {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), RATE_LIMIT_REDIS_TIMEOUT_MS);
        });
        try {
            return await Promise.race([answer, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    private noteSharedSilent(): void {
        this.sharedRetryAt = Date.now() + RATE_LIMIT_REDIS_RETRY_AFTER_MS;
        if (this.sharedSilent) return;
        this.sharedSilent = true;
        $logger.error(`[rate-limit] Redis did not answer in ${RATE_LIMIT_REDIS_TIMEOUT_MS} ms, counting in memory until it does`);
    }

    private noteSharedFailed(failure: unknown): void {
        const now = Date.now();
        if (now - this.sharedErrorLoggedAt < RATE_LIMIT_REDIS_ERROR_LOG_INTERVAL_MS) return;
        this.sharedErrorLoggedAt = now;
        $logger.error(failure, '[rate-limit] Redis failed, counting in memory');
    }

    private async take(args: RateLimitTakeArgs): Promise<RateLimitDecision> {
        const { counter, key, cost } = args;
        try {
            const result = await counter.limiter.consume(key, cost);
            return this.decision({ result, limit: counter.limit, allowed: true, cost });
        } catch (rejection) {
            if (rejection instanceof RateLimiterRes) return this.decision({ result: rejection, limit: counter.limit, allowed: false, cost });
            throw rejection;
        }
    }

    private decision(args: RateLimitDecisionArgs): RateLimitDecision {
        const { result, limit } = args;
        return {
            allowed: args.allowed,
            limit,
            remaining: Math.max(0, result.remainingPoints),
            resetSeconds: Math.max(1, Math.ceil(result.msBeforeNext / 1000)),
            firstOverLimit: !args.allowed && result.consumedPoints - args.cost <= limit,
        };
    }

    private noteOverLimit(args: RateLimitOverLimitNoteArgs): boolean {
        const id = `${args.scope}:${args.key}`;
        const now = Date.now();
        const knownUntil = this.overLimitUntil.get(id);
        if (knownUntil !== undefined && knownUntil > now) return false;

        if (this.overLimitUntil.size >= RATE_LIMIT_OVER_LIMIT_MEMORY) this.overLimitUntil.clear();
        this.overLimitUntil.set(id, now + args.resetSeconds * 1000);
        return true;
    }

    private windowOf(scope: RateLimitScope): number {
        return this.config.windows[scope];
    }

    private perScope(build: (scope: RateLimitScope) => RateLimitCounter): Record<RateLimitScope, RateLimitCounter> {
        return Object.fromEntries(RATE_LIMIT_SCOPES.map((scope) => [scope, build(scope)])) as Record<RateLimitScope, RateLimitCounter>;
    }

    private buildLocal(scope: RateLimitScope): RateLimitCounter {
        const limit = Math.max(1, Math.ceil(this.config.limits[scope] / this.config.workers));
        return {
            limit,
            limiter: new RateLimiterMemory({ points: limit, duration: this.windowOf(scope), keyPrefix: `${this.config.keyPrefix}:${scope}` }),
        };
    }

    private buildShared(args: RateLimitSharedBuildArgs): RateLimitCounter {
        const config = this.config;
        const limit = config.limits[args.scope];
        return {
            limit,
            limiter: new RateLimiterRedis({
                storeClient: args.redis,
                useRedisPackage: true,
                points: limit,
                duration: this.windowOf(args.scope),
                keyPrefix: `${config.keyPrefix}:${args.scope}`,
                rejectIfRedisNotReady: true,
                // a key that is over its limit is refused from memory until its window ends, without asking Redis again;
                // in report mode nothing is refused, so every request has to be counted
                inMemoryBlockOnConsumed: config.mode === 'enforce' ? limit + 1 : 0,
            }),
        };
    }
}
