import { watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { useIntegrationsStore } from '@/stores/integrations.store'

const POLL_INTERVAL_MS = 5000

export function useIntegrationCommentSyncPolling(projectId: () => number) {
  const integrationsStore = useIntegrationsStore()

  const { pause, resume } = useIntervalFn(() => void integrationsStore.refreshIntegrations(projectId()), POLL_INTERVAL_MS, {
    immediate: false,
  })

  watch(
    () => integrationsStore.commentSyncRunning && projectId() > 0,
    (running) => (running ? resume() : pause()),
    { immediate: true },
  )
}
