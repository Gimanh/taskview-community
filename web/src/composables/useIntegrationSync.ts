import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IntegrationItem, IntegrationResponseSync } from 'taskview-api'
import { logError } from '@/helpers/Helper'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'

export function useIntegrationSync(integration: () => IntegrationItem) {
  const { t } = useI18n()
  const toast = useToast()
  const integrationsStore = useIntegrationsStore()
  const syncing = ref(false)

  function failureDescription(result: IntegrationResponseSync): string | undefined {
    if (result.reason === 'no_access') return t('integrations.syncFailedNoAccess')
    if (result.reason === 'provider_error') return t('integrations.syncFailedProvider', { provider: INTEGRATION_PROVIDERS[integration().provider].label })
    return undefined
  }

  function showResult(result: IntegrationResponseSync) {
    if (result.status === 'in_progress') {
      toast.add({ title: t('integrations.syncInProgress'), color: 'info' })
      return
    }
    if (result.status === 'failed') {
      toast.add({ title: t('integrations.syncFailed'), description: failureDescription(result), color: 'error' })
      return
    }
    const tasks = t('integrations.syncResult', { tasks: result.tasksCreated })
    if (result.comments === 'started') toast.add({ title: t('integrations.syncStarted'), description: tasks, color: 'success' })
    else if (result.comments === 'already_running') toast.add({ title: t('integrations.syncDone'), description: `${tasks} · ${t('integrations.commentsAlreadyRunning')}`, color: 'success' })
    else toast.add({ title: t('integrations.syncDone'), description: tasks, color: 'success' })
  }

  async function sync() {
    if (syncing.value) return
    syncing.value = true
    try {
      showResult(await integrationsStore.syncIntegration(integration().id))
      void integrationsStore.refreshIntegrations(integration().projectId)
    } catch (err) {
      logError(err)
      toast.add({ title: t('integrations.syncFailed'), color: 'error' })
    } finally {
      syncing.value = false
    }
  }

  return { syncing, sync }
}
