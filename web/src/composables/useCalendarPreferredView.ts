import { computed } from 'vue'
import { useLsRef } from '@/composables/useLsRef'
import { DESKTOP_CALENDAR_VIEWS, MOBILE_CALENDAR_VIEWS, type CalendarView } from './useCalendarRouteState'

const STORAGE_KEY = 'taskview:calendar:view'
const MOBILE_STORAGE_KEY = 'taskview:calendar:viewMobile'

export function useCalendarPreferredView(mobile: boolean) {
  const offered = mobile ? MOBILE_CALENDAR_VIEWS : DESKTOP_CALENDAR_VIEWS
  const fallback: CalendarView = mobile ? 'month' : 'hours'
  const stored = useLsRef<string>(mobile ? MOBILE_STORAGE_KEY : STORAGE_KEY, '')
  const preferred = computed<CalendarView>(() => offered.find((view) => view === stored.value) ?? fallback)

  function remember(view: CalendarView) {
    stored.value = view
  }

  return { preferred, remember }
}
