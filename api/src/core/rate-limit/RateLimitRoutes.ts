import type { Request } from 'express';
import { RateLimitRules } from './RateLimitRules';
import { RATE_LIMIT_ROUTE_RULES } from './rate-limit.routes';
import type { RateLimitRouteRule } from './rate-limit.types';

export class RateLimitRoutes {
    private static readonly rules: RateLimitRouteRule[] = [...RATE_LIMIT_ROUTE_RULES];

    /** An app built again in the same process adds its rules again: a rule already there is not added twice */
    static add(rule: RateLimitRouteRule): void {
        if (!RateLimitRoutes.rules.includes(rule)) RateLimitRoutes.rules.push(rule);
    }

    static matching(req: Request): RateLimitRouteRule[] {
        const path = RateLimitRules.pathOf(req);
        return RateLimitRoutes.rules.filter(
            (rule) =>
                (rule.methods?.includes(req.method) ?? true) &&
                (rule.paths?.includes(path) || (rule.prefix !== undefined && (path === rule.prefix || path.startsWith(`${rule.prefix}/`))))
        );
    }
}
