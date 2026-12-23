import type { Response } from 'express'
import { CALENDAR_FEED_LOCALS_KEY, type CalendarFeedOwnerLookup, type CalendarFeedRememberArgs } from './types'

export class CalendarFeedLocals {
  static remember(args: CalendarFeedRememberArgs): void {
    args.res.locals[CALENDAR_FEED_LOCALS_KEY] = args.lookup
  }

  static recall(res: Response): CalendarFeedOwnerLookup | null {
    return (res.locals[CALENDAR_FEED_LOCALS_KEY] as CalendarFeedOwnerLookup | undefined) ?? null
  }
}
