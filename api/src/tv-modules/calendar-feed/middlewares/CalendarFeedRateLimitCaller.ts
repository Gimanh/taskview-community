import type { NextFunction, Request, Response } from 'express'
import { $logger } from '../../../modules/logget'
import { CalendarFeedLocals } from '../CalendarFeedLocals'
import { CalendarFeedRepository } from '../CalendarFeedRepository'
import { CalendarFeedTokens } from '../CalendarFeedTokens'

export class CalendarFeedRateLimitCaller {
  private static readonly METHODS = ['GET', 'HEAD']

  static readonly handler = async (req: Request, res: Response, next: NextFunction) => {
    if (CalendarFeedRateLimitCaller.METHODS.includes(req.method)) {
      const token = CalendarFeedTokens.fromFile(req.path.replace(/^\/+|\/+$/g, ''))
      const tokenHash = token ? CalendarFeedTokens.hash(token) : null
      const owner = tokenHash
        ? await new CalendarFeedRepository().findOwnerByTokenHash(tokenHash).catch((error) => {
            $logger.warn(
              { errorName: error instanceof Error ? error.name : typeof error },
              '[calendar-feed] owner lookup for the rate limit failed, counting the request as anonymous'
            )
            return null
          })
        : null
      if (tokenHash && owner) {
        req.rateLimitCaller = { scope: 'feed', key: String(owner.userId) }
        CalendarFeedLocals.remember({ res, lookup: { tokenHash, owner } })
      }
    }
    next()
  }
}
