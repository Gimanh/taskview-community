import { useI18n } from 'vue-i18n'
import type { WorkTimeOutcome } from '@/components/features/work-time/workTime.types'

export function useWorkTimeFeedback() {
  const { t } = useI18n()
  const toast = useToast()

  const report = (outcome: WorkTimeOutcome): boolean => {
    if (outcome.ok) return true
    const description = outcome.error === 'locked' ? outcome.message ?? undefined : undefined
    toast.add({ title: t(`workTime.errors.${outcome.error}`), description, color: 'error' })
    return false
  }

  return { report }
}
