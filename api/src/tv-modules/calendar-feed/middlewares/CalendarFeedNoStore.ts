import type { NextFunction, Request, Response } from 'express'

export class CalendarFeedNoStore {
  static readonly handler = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  }
}
