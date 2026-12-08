export const RATE_LIMIT_FALLBACK_WAIT_SECONDS = 5
export const RATE_LIMIT_MAX_WAIT_SECONDS = 120
// The API puts this header on a refusal by its request limit. Other endpoints answer 429 with a meaning of their
// own (sign-in lockout, comment limit), and those are for the screen that sent the request to explain.
export const RATE_LIMIT_SCOPE_HEADER = 'ratelimit-scope'
