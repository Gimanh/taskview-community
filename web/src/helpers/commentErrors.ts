import { isAxiosError } from 'axios'
import { logError } from '@/helpers/Helper'
import { isRequestLimitRefusal } from '@/helpers/rateLimit'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type { CommentWriteError, CommentWriteErrorArgs } from '@/types/comments.types'

const SYNC_RETRY_FALLBACK_SECONDS = 60

export function commentWriteError(args: CommentWriteErrorArgs): CommentWriteError {
  logError(args.err)
  const errorParams = args.provider ? { provider: INTEGRATION_PROVIDERS[args.provider].label } : undefined
  const status = isAxiosError(args.err) ? args.err.response?.status : undefined
  if (status === 429 && isRequestLimitRefusal(args.err)) return { errorKey: args.fallback }
  const mapped = status === undefined ? undefined : args.statusKeys[status]
  if (mapped) return { errorKey: mapped, errorParams }
  if (status === 429) return { errorKey: 'comments.errors.rateLimited' }
  return { errorKey: args.fallback }
}

export function commentsSyncRetryAfter(err: unknown): number {
  if (!isAxiosError(err)) return SYNC_RETRY_FALLBACK_SECONDS
  const data: unknown = err.response?.data
  const fromBody = typeof data === 'object' && data !== null && 'retryAfterSeconds' in data ? Number(data.retryAfterSeconds) : NaN
  const seconds = Number.isFinite(fromBody) ? fromBody : Number(err.response?.headers?.['retry-after'])
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : SYNC_RETRY_FALLBACK_SECONDS
}

export function isEndpointStatus(err: unknown, status: number): boolean {
  return isAxiosError(err) && err.response?.status === status && !isRequestLimitRefusal(err)
}
