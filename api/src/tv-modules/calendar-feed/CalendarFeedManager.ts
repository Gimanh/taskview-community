import type { CalendarFeedState } from 'taskview-api'
import { CalendarFeedRenderer } from './CalendarFeedRenderer'
import { CalendarFeedRepository } from './CalendarFeedRepository'
import { CalendarFeedTokens } from './CalendarFeedTokens'
import {
  CALENDAR_FEED_FILE_SUFFIX,
  CALENDAR_FEED_ICS_PATH,
  type CalendarFeedCreateArgs,
  type CalendarFeedMutationResult,
  type CalendarFeedRenderArgs,
  type CalendarFeedSecret,
  type CalendarFeedStateArgs,
  type CalendarFeedStateBuildArgs,
  type CalendarFeedUpdateArgs,
  type CalendarFeedUrlArgs,
} from './types'

export class CalendarFeedManager {
  private static sharedInstance: CalendarFeedManager | null = null
  private readonly repository: CalendarFeedRepository
  private readonly renderer: CalendarFeedRenderer

  constructor() {
    this.repository = new CalendarFeedRepository()
    this.renderer = new CalendarFeedRenderer()
  }

  static instance(): CalendarFeedManager {
    if (!CalendarFeedManager.sharedInstance) CalendarFeedManager.sharedInstance = new CalendarFeedManager()
    return CalendarFeedManager.sharedInstance
  }

  async getState(args: CalendarFeedStateArgs): Promise<CalendarFeedState> {
    const row = await this.repository.findByUserId(args.userId)
    return this.toState({ row, baseUrl: args.baseUrl, token: null })
  }

  async create(args: CalendarFeedCreateArgs): Promise<CalendarFeedMutationResult> {
    const secret = this.newSecret()
    if (!secret) return { ok: false, code: 'encryption_unavailable' }
    const row = await this.repository.enable({
      userId: args.userId,
      tokenHash: secret.tokenHash,
      tokenEncrypted: secret.tokenEncrypted,
      locale: args.locale,
    })
    if (!row) return { ok: false, code: 'conflict' }
    return { ok: true, state: this.toState({ row, baseUrl: args.baseUrl, token: secret.token }) }
  }

  async regenerate(args: CalendarFeedStateArgs): Promise<CalendarFeedMutationResult> {
    const secret = this.newSecret()
    if (!secret) return { ok: false, code: 'encryption_unavailable' }
    const row = await this.repository.rotate({
      userId: args.userId,
      tokenHash: secret.tokenHash,
      tokenEncrypted: secret.tokenEncrypted,
    })
    if (!row) return { ok: false, code: 'not_found' }
    return { ok: true, state: this.toState({ row, baseUrl: args.baseUrl, token: secret.token }) }
  }

  async update(args: CalendarFeedUpdateArgs): Promise<CalendarFeedMutationResult> {
    const row = await this.repository.updateSettings({
      userId: args.userId,
      scope: args.scope,
      includeCompleted: args.includeCompleted,
      locale: args.locale,
    })
    if (!row) return { ok: false, code: 'not_found' }
    return { ok: true, state: this.toState({ row, baseUrl: args.baseUrl, token: null }) }
  }

  async disable(args: CalendarFeedStateArgs): Promise<CalendarFeedState> {
    const row = await this.repository.disable(args.userId)
    return this.toState({ row, baseUrl: args.baseUrl, token: null })
  }

  async turnOff(userId: number): Promise<void> {
    await this.repository.disable(userId)
  }

  async render(args: CalendarFeedRenderArgs): Promise<string | null> {
    return await this.renderer.render(args)
  }

  private newSecret(): CalendarFeedSecret | null {
    if (!CalendarFeedTokens.usable()) return null
    const token = CalendarFeedTokens.generate()
    try {
      return { token, tokenHash: CalendarFeedTokens.hash(token), tokenEncrypted: CalendarFeedTokens.seal(token) }
    } catch {
      return null
    }
  }

  private toState(args: CalendarFeedStateBuildArgs): CalendarFeedState {
    const { row } = args
    const enabled = Boolean(row?.tokenHash)
    if (!row || !enabled) {
      return {
        enabled: false,
        url: null,
        scope: row?.scope ?? 'assigned',
        includeCompleted: row?.includeCompleted ?? false,
        locale: row?.locale ?? 'en',
        createdAt: null,
        lastAccessedAt: null,
      }
    }
    const token =
      args.token ??
      (row.tokenEncrypted && row.tokenHash
        ? CalendarFeedTokens.reveal({ encrypted: row.tokenEncrypted, hash: row.tokenHash })
        : null)
    return {
      enabled: true,
      url: token ? this.urlOf({ baseUrl: args.baseUrl, token }) : null,
      scope: row.scope,
      includeCompleted: row.includeCompleted,
      locale: row.locale,
      createdAt: row.tokenCreatedAt?.toISOString() ?? null,
      lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
    }
  }

  private urlOf(args: CalendarFeedUrlArgs): string {
    return `${args.baseUrl}${CALENDAR_FEED_ICS_PATH}/${args.token}${CALENDAR_FEED_FILE_SUFFIX}`
  }
}
