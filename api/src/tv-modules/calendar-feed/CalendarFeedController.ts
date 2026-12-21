import { ArkErrors } from 'arktype'
import type { Request, Response } from 'express'
import { PublicApiUrl } from '../../modules/public-url'
import { logError } from '../../utils/api'
import { CalendarFeedManager } from './CalendarFeedManager'
import { callWithCatch } from '../../utils/helpers'
import { CalendarFeedLocals } from './CalendarFeedLocals'
import { CalendarFeedTokens } from './CalendarFeedTokens'
import {
  CALENDAR_FEED_ENCRYPTION_UNAVAILABLE_BODY,
  CALENDAR_FEED_FAILED_BODY,
  CALENDAR_FEED_FILE_NAME,
  CALENDAR_FEED_NOT_FOUND_BODY,
  CalendarFeedCreateArkType,
  CalendarFeedUpdateArkType,
  type CalendarFeedReplyArgs,
} from './types'

export class CalendarFeedController {
  private static readonly PLAIN_TEXT = 'text/plain; charset=utf-8'
  private get manager() {
    return CalendarFeedManager.instance()
  }

  fetch = async (req: Request, res: Response) => {
    const userId = req.appUser.getUserData()?.id
    if (!userId) return res.status(401).end()

    const state = await callWithCatch(() => this.manager.getState({ userId, baseUrl: PublicApiUrl.base(req) }))
    if (!state) return res.status(500).end()
    return res.tvJson(state)
  }

  create = async (req: Request, res: Response) => {
    const data = CalendarFeedCreateArkType(req.body)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)

    const userId = req.appUser.getUserData()?.id
    if (!userId) return res.status(401).end()

    const result = await callWithCatch(() =>
      this.manager.create({ userId, baseUrl: PublicApiUrl.base(req), locale: data.locale })
    )
    return CalendarFeedController.reply({ res, result })
  }

  regenerate = async (req: Request, res: Response) => {
    const userId = req.appUser.getUserData()?.id
    if (!userId) return res.status(401).end()

    const result = await callWithCatch(() => this.manager.regenerate({ userId, baseUrl: PublicApiUrl.base(req) }))
    return CalendarFeedController.reply({ res, result })
  }

  update = async (req: Request, res: Response) => {
    const data = CalendarFeedUpdateArkType(req.body)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)

    const userId = req.appUser.getUserData()?.id
    if (!userId) return res.status(401).end()

    const result = await callWithCatch(() =>
      this.manager.update({
        userId,
        baseUrl: PublicApiUrl.base(req),
        scope: data.scope,
        includeCompleted: data.includeCompleted,
        locale: data.locale,
      })
    )
    return CalendarFeedController.reply({ res, result })
  }

  turnOff = async (req: Request, res: Response) => {
    const userId = req.appUser.getUserData()?.id
    if (!userId) return res.status(401).end()

    const state = await callWithCatch(() => this.manager.disable({ userId, baseUrl: PublicApiUrl.base(req) }))
    if (!state) return res.status(500).end()
    return res.tvJson(state)
  }

  ics = async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Robots-Tag', 'noindex')

    const token = CalendarFeedTokens.fromFile(String(req.params.file ?? ''))
    if (!token) return CalendarFeedController.notFound(res)

    let body: string | null
    try {
      body = await this.manager.render({ token, known: CalendarFeedLocals.recall(res) })
    } catch (error) {
      logError(error)
      return res.status(500).type(CalendarFeedController.PLAIN_TEXT).send(CALENDAR_FEED_FAILED_BODY)
    }
    if (body === null) return CalendarFeedController.notFound(res)

    res.setHeader('Content-Disposition', `inline; filename="${CALENDAR_FEED_FILE_NAME}"`)
    return res.status(200).type('text/calendar; charset=utf-8').send(body)
  }

  private static notFound(res: Response) {
    return res.status(404).type(CalendarFeedController.PLAIN_TEXT).send(CALENDAR_FEED_NOT_FOUND_BODY)
  }

  private static reply(args: CalendarFeedReplyArgs) {
    const { res, result } = args
    if (!result) return res.status(500).end()
    if (result.ok) return res.tvJson(result.state)
    switch (result.code) {
      case 'conflict':
        return res.status(409).end()
      case 'not_found':
        return res.status(404).end()
      case 'encryption_unavailable':
        return res.status(503).type(CalendarFeedController.PLAIN_TEXT).send(CALENDAR_FEED_ENCRYPTION_UNAVAILABLE_BODY)
    }
  }
}
