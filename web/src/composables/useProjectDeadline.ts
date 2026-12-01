import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { getLocalTimeZone, parseDate, today } from '@internationalized/date'
import { useI18n } from 'vue-i18n'

export function useProjectDeadline(deadline: MaybeRefOrGetter<string | null | undefined>) {
  const { locale } = useI18n()

  const day = computed(() => {
    const value = toValue(deadline)
    return value ? parseDate(value) : null
  })

  const formatted = computed(() => {
    if (!day.value) return ''
    const formatter = new Intl.DateTimeFormat(locale.value, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    return formatter.format(day.value.toDate('UTC'))
  })

  const overdue = computed(() => !!day.value && day.value.compare(today(getLocalTimeZone())) < 0)

  return { formatted, overdue }
}
