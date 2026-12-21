import { TASK_BULK_MAX_TASKS } from '../../tv-modules/tasks/task-bulk.types';
import type { RateLimitCostRule, RateLimitEnvNumber, RateLimitMode, RateLimitScope } from './rate-limit.types';

export const RATE_LIMIT_MODES: readonly RateLimitMode[] = ['enforce', 'report', 'off'];
export const RATE_LIMIT_SCOPES: readonly RateLimitScope[] = ['ip', 'anonymous', 'user', 'token', 'feed'];
export const RATE_LIMIT_WINDOW_SECONDS = 60;
// Other endpoints answer 429 with a meaning of their own (sign-in lockout, comment limit); this header on a refusal
// tells the client that it is the request limit, and which one.
export const RATE_LIMIT_SCOPE_HEADER = 'RateLimit-Scope';
export const RATE_LIMIT_DEFAULT_WORKERS = 2;
export const RATE_LIMIT_OVER_LIMIT_MEMORY = 10_000;
export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;
export const RATE_LIMIT_REDIS_RETRY_AFTER_MS = 5000;
export const RATE_LIMIT_REDIS_ERROR_LOG_INTERVAL_MS = 60_000;

export const RATE_LIMIT_REDIS_PROTOCOLS: readonly string[] = ['redis:', 'rediss:'];
export const REDIS_RECONNECT_STEP_MS = 200;
export const REDIS_RECONNECT_MAX_DELAY_MS = 5000;

export const RATE_LIMIT_ENV_LIMITS = {
    ip: { name: 'RATE_LIMIT_IP_PER_MINUTE', fallback: 6000 },
    anonymous: { name: 'RATE_LIMIT_ANONYMOUS_PER_MINUTE', fallback: 300 },
    user: { name: 'RATE_LIMIT_USER_PER_MINUTE', fallback: 1200 },
    token: { name: 'RATE_LIMIT_TOKEN_PER_MINUTE', fallback: 600 },
    feed: { name: 'RATE_LIMIT_FEED_PER_MINUTE', fallback: 30 },
} as const satisfies Record<string, RateLimitEnvNumber>;

export const RATE_LIMIT_TASKS_PER_POINT = 10;

// All the API tokens of one user together are held to the limit of a user, counted apart from the sessions of
// that user: otherwise every new token would be one more limit.
export const RATE_LIMIT_TOKEN_OWNER_KEY_PREFIX = 'tokens:';

// An IPv6 client owns a whole /64 network and can send every request from a new address of it, so the network
// is what is counted. An IPv4 address written as IPv6 (::ffff:a.b.c.d) is counted as that IPv4 address.
export const RATE_LIMIT_IPV6_HEXTETS = 8;
export const RATE_LIMIT_IPV6_NETWORK_HEXTETS = 4;
export const RATE_LIMIT_IPV4_MAPPED_PREFIX: readonly number[] = [0, 0, 0, 0, 0, 0xffff];

// Requests that weigh more than one: the limit counts the work, not the calls
export const RATE_LIMIT_COST_RULES: RateLimitCostRule[] = [
    {
        method: 'POST',
        path: '/module/tasks/bulk',
        cost: (req) => {
            const taskIds: unknown = req.body?.taskIds;
            if (!Array.isArray(taskIds)) return 1;
            // a list longer than the operation accepts is refused by validation: it costs no more than the longest valid one
            return 1 + Math.ceil(Math.min(taskIds.length, TASK_BULK_MAX_TASKS) / RATE_LIMIT_TASKS_PER_POINT);
        },
    },
];

// Callers that prove themselves with a signature or a token of their own and come from one address in bursts
// (a git provider, an identity provider, images of a note): the per-address limit for requests without a session
// would cut them off. The limit per address in total still applies to them.
export const RATE_LIMIT_OWN_AUTH_PREFIXES = [
    '/module/integrations/webhook/',
    '/module/messaging/telegram/webhook',
    '/module/messaging/slack/commands',
    '/module/messaging/slack/interactivity',
    '/module/files/content/',
    '/scim/v2',
];

// Paths that carry a secret: the over-limit log line names the prefix only
export const RATE_LIMIT_REDACTED_PATH_PREFIXES = ['/module/calendar-feed/ics/'];
export const RATE_LIMIT_REDACTED_PATH_SUFFIX = ':token';
