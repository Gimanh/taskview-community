import type { AppUser } from './src/core/AppUser';
import type { RateLimitCaller } from './src/core/rate-limit/rate-limit.types';

declare global {
    namespace Express {
        interface Request {
            appUser: AppUser;
            rateLimitCaller?: RateLimitCaller;
        }

        interface Response {
            tvJson<T extends any>(data: T): void;
        }
    }
}
