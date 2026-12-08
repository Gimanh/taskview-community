import { RATE_LIMIT_FALLBACK_WAIT_SECONDS, RATE_LIMIT_MAX_WAIT_SECONDS, RATE_LIMIT_SCOPE_HEADER } from './rate-limit.config'
import type { RateLimitedError } from './rateLimit.types'

export function rateLimitWaitSeconds(error: unknown): number | null {
  const response = (error as RateLimitedError | null)?.response
  if (response?.status !== 429 || !response.headers?.[RATE_LIMIT_SCOPE_HEADER]) return null
  const seconds = Number(response.headers?.['retry-after'])
  if (!Number.isFinite(seconds) || seconds <= 0) return RATE_LIMIT_FALLBACK_WAIT_SECONDS
  return Math.min(Math.ceil(seconds), RATE_LIMIT_MAX_WAIT_SECONDS)
}

export function isTransientRequestError(error: unknown): boolean {
  const status = (error as RateLimitedError | null)?.response?.status
  return status === undefined || status === 429 || status >= 500
}

export function isRequestLimitRefusal(error: unknown): boolean {
  return rateLimitWaitSeconds(error) !== null
}

export function isEndpointRateLimit(error: unknown): boolean {
  return (error as RateLimitedError | null)?.response?.status === 429 && !isRequestLimitRefusal(error)
}
