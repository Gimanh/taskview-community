import type { RateLimitRouteKeyArgs } from '../../../core/rate-limit/rate-limit.types'
import { $logger } from '../../../modules/logget'
import { CalendarFeedLocals } from '../CalendarFeedLocals'
import { CalendarFeedRepository } from '../CalendarFeedRepository'
import { CalendarFeedTokens } from '../CalendarFeedTokens'
import { CALENDAR_FEED_ICS_PATH } from '../types'

export class CalendarFeedRateLimitCaller {
  /** The account of a calendar link, for the rate limit; null for a link that does not exist */
  static readonly keyOf = async (args: RateLimitRouteKeyArgs): Promise<string | null> => {
    const token = CalendarFeedTokens.fromFile(args.req.path.slice(CALENDAR_FEED_ICS_PATH.length).replace(/^\/+|\/+$/g, ''))
    if (!token) return null
    const tokenHash = CalendarFeedTokens.hash(token)
    const owner = await new CalendarFeedRepository().findOwnerByTokenHash(tokenHash).catch((error) => {
      $logger.warn(
        { errorName: error instanceof Error ? error.name : typeof error },
        '[calendar-feed] owner lookup for the rate limit failed, counting the request as anonymous'
      )
      return null
    })
    if (!owner) return null
    CalendarFeedLocals.remember({ res: args.res, lookup: { tokenHash, owner } })
    return String(owner.userId)
  }
}
