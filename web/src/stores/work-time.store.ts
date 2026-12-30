import { defineStore } from 'pinia'
import { isAxiosError } from 'axios'
import type { WorkTimeStatus } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import type {
  WorkTimeClockAction,
  WorkTimeErrorKey,
  WorkTimeOutcome,
  WorkTimeRunningSaveArgs,
  WorkTimeSaveArgs,
  WorkTimeSettingsArgs,
  WorkTimeStoreState,
} from '@/components/features/work-time/workTime.types'
import { workTimeDayRange, workTimeTimezone, workTimeToday } from '@/helpers/workTime'

const KNOWN_ERRORS: WorkTimeErrorKey[] = [
  'disabled',
  'not_found',
  'invalid',
  'already_working',
  'not_working',
  'already_on_break',
  'not_on_break',
  'overlap',
  'locked',
]

function failure(err: unknown): WorkTimeOutcome {
  if (!isAxiosError(err)) return { ok: false, error: 'failed', message: null }
  const data = err.response?.data as { code?: string; message?: string } | undefined
  const code = KNOWN_ERRORS.find((known) => known === data?.code)
  if (code) return { ok: false, error: code, message: data?.message ?? null }
  if (err.response?.status === 403) return { ok: false, error: 'forbidden', message: null }
  if (err.response?.status === 400) return { ok: false, error: 'invalid', message: typeof err.response.data === 'string' ? err.response.data : null }
  return { ok: false, error: 'failed', message: null }
}

export const useWorkTimeStore = defineStore('workTime', {
  state: (): WorkTimeStoreState => ({
    organizationId: null,
    status: null,
    pendingAction: null,
    day: workTimeToday(),
    sessions: [],
    dayLoaded: false,
    loadingDay: false,
    month: null,
    loadingMonth: false,
  }),
  getters: {
    enabled: (state) => state.status?.enabled === true,
  },
  actions: {
    async loadStatus(organizationId: number): Promise<void> {
      if (this.organizationId !== organizationId) {
        this.organizationId = organizationId
        this.status = null
        this.sessions = []
        this.dayLoaded = false
        this.month = null
      }
      try {
        const status = await $tvApi.workTime.fetchStatus({ organizationId })
        if (this.organizationId === organizationId) this.status = status
      } catch {
        if (this.organizationId === organizationId) this.status = null
      }
    },

    async fetchSettings(organizationId: number): Promise<boolean | null> {
      try {
        return (await $tvApi.workTime.fetchSettings({ organizationId })).enabled
      } catch {
        return null
      }
    },

    async updateSettings(args: WorkTimeSettingsArgs): Promise<WorkTimeOutcome> {
      try {
        await $tvApi.workTime.updateSettings(args)
        if (this.organizationId === args.organizationId) await this.loadStatus(args.organizationId)
        return { ok: true }
      } catch (err) {
        return failure(err)
      }
    },

    async runClock(action: WorkTimeClockAction): Promise<WorkTimeOutcome> {
      const organizationId = this.organizationId
      if (organizationId === null || this.pendingAction) return { ok: false, error: 'failed', message: null }
      this.pendingAction = action
      try {
        const status: WorkTimeStatus = await $tvApi.workTime[action]({ organizationId })
        this.status = status
        await this.refreshOpenViews()
        return { ok: true }
      } catch (err) {
        await this.loadStatus(organizationId)
        return failure(err)
      } finally {
        this.pendingAction = null
      }
    },

    resetToToday(): void {
      this.day = workTimeToday()
      this.month = null
    },

    async loadDay(day: string): Promise<void> {
      const organizationId = this.organizationId
      if (organizationId === null) return
      this.day = day
      this.loadingDay = true
      try {
        const range = workTimeDayRange(day)
        const sessions = await $tvApi.workTime.fetchSessions({ organizationId, from: range.from, to: range.to })
        if (this.organizationId === organizationId && this.day === day) {
          this.sessions = sessions
          this.dayLoaded = true
        }
      } finally {
        this.loadingDay = false
      }
    },

    async loadMonth(month: string): Promise<void> {
      const organizationId = this.organizationId
      if (organizationId === null) return
      this.loadingMonth = true
      try {
        const result = await $tvApi.workTime.fetchMonth({ organizationId, month, timezone: workTimeTimezone() })
        if (this.organizationId === organizationId) this.month = result
      } finally {
        this.loadingMonth = false
      }
    },

    async saveSession(args: WorkTimeSaveArgs): Promise<WorkTimeOutcome> {
      const organizationId = this.organizationId
      if (organizationId === null) return { ok: false, error: 'failed', message: null }
      try {
        if (args.sessionId === null) await $tvApi.workTime.createSession({ organizationId, ...args.payload })
        else await $tvApi.workTime.updateSession({ organizationId, sessionId: args.sessionId, ...args.payload })
        await this.refreshAll()
        return { ok: true }
      } catch (err) {
        return failure(err)
      }
    },

    async saveRunning(args: WorkTimeRunningSaveArgs): Promise<WorkTimeOutcome> {
      const organizationId = this.organizationId
      if (organizationId === null) return { ok: false, error: 'failed', message: null }
      try {
        await $tvApi.workTime.updateSession({ organizationId, sessionId: args.sessionId, ...args.payload })
        await this.refreshAll()
        return { ok: true }
      } catch (err) {
        return failure(err)
      }
    },

    async deleteSession(sessionId: number): Promise<WorkTimeOutcome> {
      const organizationId = this.organizationId
      if (organizationId === null) return { ok: false, error: 'failed', message: null }
      try {
        await $tvApi.workTime.deleteSession({ organizationId, sessionId })
        await this.refreshAll()
        return { ok: true }
      } catch (err) {
        return failure(err)
      }
    },

    async exportCsv(month: string): Promise<WorkTimeOutcome> {
      const organizationId = this.organizationId
      if (organizationId === null) return { ok: false, error: 'failed', message: null }
      try {
        const blob = await $tvApi.workTime.exportCsv({ organizationId, month, timezone: workTimeTimezone() })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `work-time-${month}.csv`
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        return { ok: true }
      } catch (err) {
        return failure(err)
      }
    },

    async handleRealtimeChange(organizationId: number): Promise<void> {
      if (this.organizationId !== organizationId) return
      await this.refreshAll()
    },

    async refreshAll(): Promise<void> {
      if (this.organizationId === null) return
      await Promise.all([this.loadStatus(this.organizationId), this.refreshOpenViews()])
    },

    async refreshOpenViews(): Promise<void> {
      await Promise.all([
        this.dayLoaded ? this.loadDay(this.day) : undefined,
        this.month ? this.loadMonth(this.month.month) : undefined,
      ])
    },
  },
})
