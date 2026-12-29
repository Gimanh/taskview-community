import type { CommentsEnvLimit, CommentsLimits } from './types';

export class CommentsConfig {
    private static readonly MAX_BODY_LENGTH: CommentsEnvLimit = { name: 'COMMENTS_MAX_BODY_LENGTH', fallback: 5000, min: 1, max: 100000 };
    private static readonly MAX_FILES: CommentsEnvLimit = { name: 'COMMENTS_MAX_FILES', fallback: 5, min: 0, max: 50 };
    private static readonly RATE_LIMIT: CommentsEnvLimit = { name: 'COMMENTS_RATE_LIMIT_PER_MINUTE', fallback: 20, min: 0, max: 1000 };
    private static readonly EXTERNAL_RATE_LIMIT: CommentsEnvLimit = { name: 'COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR', fallback: 30, min: 0, max: 1000 };

    static fromEnv(): CommentsLimits {
        return {
            maxBodyLength: CommentsConfig.read(CommentsConfig.MAX_BODY_LENGTH),
            maxFiles: CommentsConfig.read(CommentsConfig.MAX_FILES),
            rateLimitPerMinute: CommentsConfig.read(CommentsConfig.RATE_LIMIT),
            externalRateLimitPerHour: CommentsConfig.read(CommentsConfig.EXTERNAL_RATE_LIMIT),
        };
    }

    static validateOnStartup(): void {
        CommentsConfig.fromEnv();
    }

    private static read(limit: CommentsEnvLimit): number {
        const raw = process.env[limit.name];
        if (raw === undefined || raw.trim() === '') return limit.fallback;
        const value = Number(raw.trim());
        if (!Number.isInteger(value) || value < limit.min || value > limit.max) {
            throw new Error(`${limit.name} has unrecognized value "${raw}". Allowed: an integer from ${limit.min} to ${limit.max}`);
        }
        return value;
    }
}
