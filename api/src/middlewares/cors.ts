import cors from 'cors';
import { RATE_LIMIT_SCOPE_HEADER } from '../core/rate-limit/rate-limit.config';
import { CorsOriginError } from './cors-origin-error';

const allow = new Set([
    ...(process.env.CORS_REMOVE_DEFAULT_ALLOWED_ORIGINS === 'true' ? [] : [
        'https://app.taskview.tech',
        'https://taskview.handscream.com',
        'capacitor://taskview.handscream.com',
        'capacitor://app.taskview.tech',
        'https://appleid.apple.com',
    ]),
    ...(process.env.CORS_ALLOWED_ORIGINS?.split(',') || []),
]);

export const corsMiddleware = cors({
    credentials: true,
    maxAge: 600,
    // the web client reads these to tell the user how long to wait after a 429
    exposedHeaders: ['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', RATE_LIMIT_SCOPE_HEADER],
    origin(origin, cb) {
        if (!origin) return cb(null, true);
        if (allow.has(origin)) return cb(null, true);
        return cb(new CorsOriginError(origin), false);
    },
});
