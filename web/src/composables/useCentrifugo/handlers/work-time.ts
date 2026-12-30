import { useWorkTimeStore } from '@/stores/work-time.store'
import type { RealtimeEventMap } from '../types'

export function handleWorkTimeChanged(data: RealtimeEventMap['work-time.changed']) {
  useWorkTimeStore().handleRealtimeChange(data.organizationId)
}
