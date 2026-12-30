import { computed } from 'vue'
import type { Time } from '@internationalized/date'
import { workTimeClock, workTimeDayOf, workTimeInstant } from '@/helpers/workTime'
import type {
  WorkTimeBuiltDraft,
  WorkTimeDraftArgs,
  WorkTimeDraftError,
  WorkTimeDraftPickArgs,
  WorkTimeDraftRanges,
} from '@/components/features/work-time/workTime.types'

const MAX_SESSION_MS = 24 * 60 * 60 * 1000
const FUTURE_TOLERANCE_MS = 60 * 1000

const clock = (time: Time) => `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`

export function useWorkTimeDraft(args: WorkTimeDraftArgs) {
  const day = computed(() => workTimeDayOf(new Date(args.date.value.year, args.date.value.month - 1, args.date.value.day)))

  const keepOriginal = computed(() => args.original !== null && workTimeDayOf(new Date(args.original.startedAt)) === day.value)

  const pick = (pickArgs: WorkTimeDraftPickArgs): Date =>
    keepOriginal.value && pickArgs.original && workTimeClock(pickArgs.original) === pickArgs.time
      ? new Date(pickArgs.original)
      : pickArgs.compute()

  const ranges = computed<WorkTimeDraftRanges | null>(() => {
    const start = args.start.value
    if (!start) return null
    const startTime = clock(start)
    const startedAt = pick({ original: args.original?.startedAt ?? null, time: startTime, compute: () => workTimeInstant({ day: day.value, time: startTime }) })
    if (args.running) return { startedAt, endedAt: null, breaks: [] }
    const end = args.end.value
    if (!end) return null
    const endTime = clock(end)
    const endedAt = pick({
      original: args.original?.endedAt ?? null,
      time: endTime,
      compute: () => (endTime === startTime ? startedAt : workTimeInstant({ day: day.value, time: endTime, after: startedAt })),
    })
    const breaks = []
    for (const item of args.breaks.value) {
      if (!item.start || !item.end) return { startedAt, endedAt, breaks: null }
      const breakStart = pick({
        original: item.startedAt,
        time: item.start,
        compute: () => {
          const instant = workTimeInstant({ day: day.value, time: item.start, after: new Date(Math.floor(startedAt.getTime() / 60_000) * 60_000 - 1) })
          return instant < startedAt ? startedAt : instant
        },
      })
      const breakEnd = pick({
        original: item.endedAt,
        time: item.end,
        compute: () => (item.end === item.start ? breakStart : workTimeInstant({ day: day.value, time: item.end, after: breakStart })),
      })
      breaks.push({ startedAt: breakStart, endedAt: breakEnd })
    }
    return { startedAt, endedAt, breaks }
  })

  const overnight = computed(() => {
    const value = ranges.value
    return value?.endedAt ? workTimeDayOf(value.endedAt) !== day.value : false
  })

  const error = computed<WorkTimeDraftError | null>(() => {
    const value = ranges.value
    if (!value) return 'missingTime'
    const now = Date.now() + FUTURE_TOLERANCE_MS
    if (value.startedAt.getTime() > now) return 'future'
    if (!value.endedAt) return null
    if (value.endedAt.getTime() <= value.startedAt.getTime()) return 'sameTime'
    if (value.endedAt.getTime() > now) return 'future'
    if (value.endedAt.getTime() - value.startedAt.getTime() > MAX_SESSION_MS) return 'tooLong'
    if (!value.breaks) return 'breakIncomplete'
    const sorted = [...value.breaks].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    let previousEnd = value.startedAt.getTime()
    for (const item of sorted) {
      if (item.endedAt.getTime() <= item.startedAt.getTime()) return 'breakEmpty'
      if (item.endedAt.getTime() > value.endedAt.getTime()) return 'breakOutside'
      if (item.startedAt.getTime() < previousEnd) return 'breakOverlap'
      previousEnd = item.endedAt.getTime()
    }
    return null
  })

  const build = (): WorkTimeBuiltDraft | null => {
    const value = ranges.value
    if (!value || error.value) return null
    return {
      startedAt: value.startedAt.toISOString(),
      endedAt: value.endedAt?.toISOString() ?? value.startedAt.toISOString(),
      breaks: (value.breaks ?? []).map((item) => ({ startedAt: item.startedAt.toISOString(), endedAt: item.endedAt.toISOString() })),
    }
  }

  return { overnight, error, build }
}
