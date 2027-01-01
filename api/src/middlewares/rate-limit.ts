import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getRedisClient } from '../core/RedisClient';
import { RateLimitConfigReader } from '../core/rate-limit/RateLimitConfig';
import { RateLimiter } from '../core/rate-limit/RateLimiter';
import { RateLimitRules } from '../core/rate-limit/RateLimitRules';
import { RATE_LIMIT_SCOPE_HEADER } from '../core/rate-limit/rate-limit.config';
import { RateLimitRoutes } from '../core/rate-limit/RateLimitRoutes';
import type { RateLimitCaller, RateLimitCheckArgs, RateLimitHeadersArgs, RateLimitRejectionArgs } from '../core/rate-limit/rate-limit.types';
import { $logger } from '../modules/logget';

export class RateLimitMiddleware {
    private readonly limiter: RateLimiter;

    constructor(limiter: RateLimiter) {
        this.limiter = limiter;
    }

    get enabled(): boolean {
        return this.limiter.enabled;
    }

    static fromEnv(): RateLimitMiddleware {
        const config = RateLimitConfigReader.fromEnv();
        return new RateLimitMiddleware(new RateLimiter({ config, redis: config.mode === 'off' ? null : getRedisClient() }));
    }

    byAddress: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
        if (!this.limiter.enabled) return next();

        if (await this.refused({ caller: { scope: 'ip', key: RateLimitRules.addressOf(req) }, cost: 1, req, res })) return;
        return next();
    };

    /** After the caller is identified: the caller, the owner of an API token and the limits of the route */
    byRequest: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
        if (!this.limiter.enabled) return next();

        let caller = RateLimitRules.callerOf(req);
        const also: RateLimitCaller[] = [];
        for (const rule of RateLimitRoutes.matching(req)) {
            const key = await rule.keyOf({ req, res });
            if (key === null) continue;
            if (rule.counts === 'also') also.push({ scope: rule.scope, key });
            else if (caller.scope === 'anonymous') caller = { scope: rule.scope, key };
        }

        const cost = RateLimitRules.costOf(req);
        const counted = caller.scope === 'anonymous' && RateLimitRules.hasOwnAuth(req) ? [] : [caller];
        const owner = RateLimitRules.tokenOwnerOf(req);
        if (owner) counted.push(owner);
        for (const counter of counted) {
            if (await this.refused({ caller: counter, cost, req, res })) return;
        }
        for (const counter of also) {
            if (await this.refused({ caller: counter, cost: 1, req, res })) return;
        }
        return next();
    };

    private async refused(args: RateLimitCheckArgs): Promise<boolean> {
        const { caller, cost, req, res } = args;
        const decision = await this.limiter.consume({ ...caller, cost });
        this.describe({ res, decision });
        if (decision.allowed) return false;
        return this.overLimit({ ...caller, decision, req, res });
    }

    private describe(args: RateLimitHeadersArgs): void {
        const { res, decision } = args;
        const described = res.getHeader('RateLimit-Remaining');
        if (described !== undefined && Number(described) <= decision.remaining) return;
        res.setHeader('RateLimit-Limit', decision.limit);
        res.setHeader('RateLimit-Remaining', decision.remaining);
        res.setHeader('RateLimit-Reset', decision.resetSeconds);
    }

    private overLimit(args: RateLimitRejectionArgs): boolean {
        const { scope, key, decision, req, res } = args;
        const enforce = this.limiter.config.mode === 'enforce';
        // one line per key and window, not one per refused request
        if (decision.firstOverLimit) {
            $logger.warn(
                { scope, key, limit: decision.limit, method: req.method, path: RateLimitRules.loggedPathOf(req), enforced: enforce },
                '[rate-limit] over the limit'
            );
        }
        if (!enforce) return false;

        res.setHeader('Retry-After', decision.resetSeconds);
        res.setHeader(RATE_LIMIT_SCOPE_HEADER, scope);
        res.status(429).send('Too many requests');
        return true;
    }
}
