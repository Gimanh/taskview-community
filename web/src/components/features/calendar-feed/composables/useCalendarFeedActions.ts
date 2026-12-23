import { useI18n } from 'vue-i18n'
import type { CalendarFeedArgUpdate } from 'taskview-api'
import { useCalendarFeedStore } from '@/stores/calendar-feed.store'
import { toFeedLocale } from '../calendarFeed.helpers'
import type { CalendarFeedOutcome } from '../calendarFeed.types'

export function useCalendarFeedActions() {
  const { t, locale } = useI18n()
  const toast = useToast()
  const store = useCalendarFeedStore()

  function notifyFailure(outcome: CalendarFeedOutcome, failedKey: string) {
    if (outcome === 'ok' || outcome === 'busy' || outcome === 'conflict') return
    if (outcome === 'notFound') {
      toast.add({ title: t('calendarFeed.turnedOffElsewhere'), color: 'warning' })
      return
    }
    if (outcome === 'encryptionUnavailable') {
      toast.add({ title: t('calendarFeed.encryptionUnavailable'), color: 'error' })
      return
    }
    toast.add({ title: t(failedKey), color: 'error' })
  }

  async function create(): Promise<boolean> {
    const outcome = await store.create(toFeedLocale(locale.value))
    if (outcome === 'ok') toast.add({ title: t('calendarFeed.created'), color: 'success' })
    notifyFailure(outcome, 'calendarFeed.actionFailed')
    return outcome === 'ok'
  }

  async function regenerate(): Promise<boolean> {
    const outcome = await store.regenerate()
    if (outcome === 'ok') toast.add({ title: t('calendarFeed.regenerated'), color: 'success' })
    notifyFailure(outcome, 'calendarFeed.actionFailed')
    return outcome === 'ok' || outcome === 'notFound'
  }

  async function turnOff(): Promise<boolean> {
    const outcome = await store.turnOff()
    if (outcome === 'ok') toast.add({ title: t('calendarFeed.turnedOff'), color: 'success' })
    notifyFailure(outcome, 'calendarFeed.actionFailed')
    return outcome === 'ok'
  }

  async function update(args: CalendarFeedArgUpdate): Promise<boolean> {
    const outcome = await store.update({ ...args, locale: toFeedLocale(locale.value) })
    if (outcome === 'ok') toast.add({ title: t('calendarFeed.saved'), color: 'success' })
    notifyFailure(outcome, 'calendarFeed.saveFailed')
    return outcome === 'ok'
  }

  return { create, regenerate, turnOff, update }
}
