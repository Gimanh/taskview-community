import { defineStore } from 'pinia'
import { isAxiosError } from 'axios'
import type { CalendarFeedArgUpdate, CalendarFeedLocale } from 'taskview-api'
import { $tvApi } from '@/plugins/axios'
import type {
  CalendarFeedOutcome,
  CalendarFeedRunArgs,
  CalendarFeedStoreState,
} from '@/components/features/calendar-feed/calendarFeed.types'

function outcomeOf(err: unknown): CalendarFeedOutcome {
  const status = isAxiosError(err) ? err.response?.status : undefined
  if (status === 409) return 'conflict'
  if (status === 404) return 'notFound'
  if (status === 503) return 'encryptionUnavailable'
  return 'failed'
}

export const useCalendarFeedStore = defineStore('calendarFeed', {
  state: (): CalendarFeedStoreState => ({
    feed: null,
    loading: false,
    loadError: false,
    pending: null,
  }),
  getters: {
    enabled: (state) => state.feed?.enabled === true,
  },
  actions: {
    async fetch(): Promise<boolean> {
      const initial = this.feed === null
      if (initial) {
        this.loading = true
        this.loadError = false
      }
      try {
        this.feed = await $tvApi.calendarFeed.fetch()
        this.loadError = false
        return true
      } catch {
        if (initial) this.loadError = true
        return false
      } finally {
        this.loading = false
      }
    },

    async run({ pending, call }: CalendarFeedRunArgs): Promise<CalendarFeedOutcome> {
      if (this.pending) return 'busy'
      this.pending = pending
      try {
        this.feed = await call()
        return 'ok'
      } catch (err) {
        const outcome = outcomeOf(err)
        if (outcome === 'conflict' || outcome === 'notFound') await this.fetch()
        return outcome
      } finally {
        this.pending = null
      }
    },

    create(locale: CalendarFeedLocale): Promise<CalendarFeedOutcome> {
      return this.run({ pending: 'create', call: () => $tvApi.calendarFeed.create({ locale }) })
    },

    regenerate(): Promise<CalendarFeedOutcome> {
      return this.run({ pending: 'regenerate', call: () => $tvApi.calendarFeed.regenerate() })
    },

    turnOff(): Promise<CalendarFeedOutcome> {
      return this.run({ pending: 'turnOff', call: () => $tvApi.calendarFeed.turnOff() })
    },

    update(args: CalendarFeedArgUpdate): Promise<CalendarFeedOutcome> {
      return this.run({ pending: 'settings', call: () => $tvApi.calendarFeed.update(args) })
    },

    async syncLocale(locale: CalendarFeedLocale): Promise<void> {
      if (!this.feed?.enabled || this.feed.locale === locale || this.pending) return
      await this.update({ locale })
    },
  },
})
