import os from 'node:os';
import { RATE_LIMIT_DEFAULT_WORKERS, RATE_LIMIT_MODES, RATE_LIMIT_REDIS_PROTOCOLS, RATE_LIMIT_SCOPES, RATE_LIMITS } from './rate-limit.config';
import type { RateLimitConfig, RateLimitEnvReadArgs, RateLimitMode, RateLimitScope } from './rate-limit.types';

export class RateLimitConfigReader {
    static fromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
        return {
            mode: RateLimitConfigReader.readMode(env),
            limits: RateLimitConfigReader.perScope((scope) => RateLimitConfigReader.readLimit({ env, limit: RATE_LIMITS[scope] })),
            windows: RateLimitConfigReader.perScope((scope) => RATE_LIMITS[scope].windowSeconds),
            keyPrefix: env.RATE_LIMIT_KEY_PREFIX?.trim() || 'tv:rl',
            workers: RateLimitConfigReader.readWorkers(env),
            redisUrl: RateLimitConfigReader.readRedisUrl(env),
        };
    }

    static validateOnStartup(): void {
        const config = RateLimitConfigReader.fromEnv();
        if (config.mode === 'off') {
            console.warn('[rate-limit] RATE_LIMIT_MODE=off: API requests are not limited');
            return;
        }
        if (!config.redisUrl) {
            console.warn(
                `[rate-limit] REDIS_URL is not set: every API worker counts requests for itself, each with 1/${config.workers} of the limits. ` +
                    'Set REDIS_URL to share the limits between the workers.'
            );
        }
        const limits = RATE_LIMIT_SCOPES.map((scope) => {
            const window = config.windows[scope] === 3600 ? 'hour' : config.windows[scope] === 60 ? 'minute' : `${config.windows[scope]} s`;
            return `${config.limits[scope]} per ${window} ${RATE_LIMITS[scope].counts}`;
        });
        console.log(`[rate-limit] ${config.mode}: ${limits.join(', ')}`);
    }

    private static perScope(value: (scope: RateLimitScope) => number): Record<RateLimitScope, number> {
        return Object.fromEntries(RATE_LIMIT_SCOPES.map((scope) => [scope, value(scope)])) as Record<RateLimitScope, number>;
    }

    private static readMode(env: NodeJS.ProcessEnv): RateLimitMode {
        const raw = env.RATE_LIMIT_MODE?.trim().toLowerCase();
        if (!raw) return 'enforce';
        const mode = RATE_LIMIT_MODES.find((known) => known === raw);
        if (!mode) throw new Error(`RATE_LIMIT_MODE has unrecognized value "${env.RATE_LIMIT_MODE}". Allowed: ${RATE_LIMIT_MODES.join(', ')}`);
        return mode;
    }

    private static readRedisUrl(env: NodeJS.ProcessEnv): string | null {
        const raw = env.REDIS_URL?.trim();
        if (!raw) return null;
        const url = URL.canParse(raw) ? new URL(raw) : null;
        if (!url?.hostname || !RATE_LIMIT_REDIS_PROTOCOLS.includes(url.protocol)) {
            throw new Error('REDIS_URL has unrecognized value. Allowed: an address like redis://host:6379 or rediss://host:6379');
        }
        return raw;
    }

    private static readLimit(args: RateLimitEnvReadArgs): number {
        const { env, limit } = args;
        const raw = env[limit.env];
        if (raw === undefined || raw.trim() === '') return limit.fallback;
        const value = Number(raw.trim());
        if (!Number.isInteger(value) || value < 1) {
            throw new Error(`${limit.env} has unrecognized value "${raw}". Allowed: a positive integer`);
        }
        return value;
    }

    private static readWorkers(env: NodeJS.ProcessEnv): number {
        const raw = env.PM2_INSTANCES?.trim();
        if (raw === 'max') return Math.max(1, os.cpus().length);
        return Number(raw) > 0 ? Math.floor(Number(raw)) : RATE_LIMIT_DEFAULT_WORKERS;
    }
}
