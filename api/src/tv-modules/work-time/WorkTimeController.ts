import { ArkErrors } from 'arktype'
import type { Request, Response } from 'express'
import { $logger } from '../../modules/logget'
import { parsePositiveInt } from '../../utils/helpers'
import { WorkTimeManager } from './WorkTimeManager'
import {
  WorkTimeMonthArkType,
  WorkTimeRangeArkType,
  WorkTimeSessionCreateArkType,
  WorkTimeSessionUpdateArkType,
  WorkTimeSettingsUpdateArkType,
  type WorkTimeErrorCode,
  type WorkTimeHandler,
  type WorkTimeMemberArgs,
  type WorkTimeResult,
} from './types'

export class WorkTimeController {
  private static readonly STATUS_BY_CODE: Record<WorkTimeErrorCode, number> = {
    disabled: 403,
    not_found: 404,
    invalid: 400,
    already_working: 409,
    not_working: 409,
    already_on_break: 409,
    not_on_break: 409,
    overlap: 409,
    locked: 409,
  }

  private get manager() {
    return WorkTimeManager.instance()
  }

  settings = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return res.tvJson(await this.manager.settings(member.organizationId))
  })

  updateSettings = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    const data = WorkTimeSettingsUpdateArkType(req.body)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    return res.tvJson(await this.manager.updateSettings({ ...member, enabled: data.enabled }))
  })

  status = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return res.tvJson(await this.manager.status(member))
  })

  clockIn = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return this.send(res, await this.manager.clockIn(member))
  })

  startBreak = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return this.send(res, await this.manager.startBreak(member))
  })

  endBreak = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return this.send(res, await this.manager.endBreak(member))
  })

  clockOut = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    return this.send(res, await this.manager.clockOut(member))
  })

  sessions = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    const data = WorkTimeRangeArkType(req.query)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    return this.send(res, await this.manager.sessions({ ...member, from: data.from, to: data.to }))
  })

  createSession = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    const data = WorkTimeSessionCreateArkType(req.body)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    return this.send(res, await this.manager.createSession({ ...member, input: data }))
  })

  updateSession = this.safely(async (req, res) => {
    const member = this.member(req)
    const sessionId = parsePositiveInt(req.params.sessionId)
    if (!member || sessionId === null) return res.status(400).end()
    const data = WorkTimeSessionUpdateArkType(req.body)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    return this.send(res, await this.manager.updateSession({ ...member, sessionId, input: data }))
  })

  deleteSession = this.safely(async (req, res) => {
    const member = this.member(req)
    const sessionId = parsePositiveInt(req.params.sessionId)
    if (!member || sessionId === null) return res.status(400).end()
    return this.send(res, await this.manager.deleteSession({ ...member, sessionId }))
  })

  month = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    const data = WorkTimeMonthArkType(req.query)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    return res.tvJson(await this.manager.month({ ...member, month: data.month, timezone: data.timezone }))
  })

  exportCsv = this.safely(async (req, res) => {
    const member = this.member(req)
    if (!member) return res.status(400).end()
    const data = WorkTimeMonthArkType(req.query)
    if (data instanceof ArkErrors) return res.status(400).send(data.summary)
    const file = await this.manager.csv({ ...member, month: data.month, timezone: data.timezone })
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`)
    res.setHeader('Cache-Control', 'no-store')
    // The byte order mark makes spreadsheets read the file as UTF-8
    return res.send(`﻿${file.content}`)
  })

  private member(req: Request): WorkTimeMemberArgs | null {
    const organizationId = parsePositiveInt(req.params.orgId)
    const userId = req.appUser.getUserData()?.id
    if (organizationId === null || !userId) return null
    return { organizationId, userId }
  }

  private send<T>(res: Response, result: WorkTimeResult<T>) {
    if (result.ok) return res.tvJson(result.data)
    return res.status(WorkTimeController.STATUS_BY_CODE[result.code]).json({ code: result.code, message: result.message ?? result.code })
  }

  private safely(handler: WorkTimeHandler) {
    return async (req: Request, res: Response) => {
      try {
        await handler(req, res)
      } catch (error) {
        $logger.error(error, '[WorkTimeController] request failed')
        if (!res.headersSent) res.status(500).end()
      }
    }
  }
}
