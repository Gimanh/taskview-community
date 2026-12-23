import { computed, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDistanceToNow, type Locale as DateFnsLocale } from 'date-fns'
import { de, enUS, es, ptBR, ru } from 'date-fns/locale'
import type { CalendarFeedLocale } from 'taskview-api'
import { toFeedLocale } from '../calendarFeed.helpers'

const DATE_FNS_LOCALES: Record<CalendarFeedLocale, DateFnsLocale> = {
  en: enUS,
  ru,
  de,
  es,
  'pt-BR': ptBR,
}

export function useCalendarFeedLastChecked(lastAccessedAt: Ref<string | null>) {
  const { t, locale } = useI18n()

  return computed(() => {
    if (!lastAccessedAt.value) return t('calendarFeed.lastCheckedNever')
    const time = formatDistanceToNow(new Date(lastAccessedAt.value), {
      addSuffix: true,
      locale: DATE_FNS_LOCALES[toFeedLocale(locale.value)],
    })
    return t('calendarFeed.lastChecked', { time })
  })
}
