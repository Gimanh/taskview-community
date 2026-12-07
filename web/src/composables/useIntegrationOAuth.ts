import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import $api from '@/helpers/axios'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { useTaskViewMainUrl } from '@/composables/useTaskViewMainUrl'
import type { IntegrationOAuthReturnArgs, IntegrationOAuthStartArgs } from './useIntegrationOAuth.types'

export function startIntegrationOAuth(args: IntegrationOAuthStartArgs) {
  const baseUrl = useTaskViewMainUrl()
  const token = $api.defaults.headers.common['Authorization']?.toString().replace('Bearer ', '') || ''
  const params = new URLSearchParams({ projectId: String(args.projectId), token })
  if (args.authType) params.set('authType', args.authType)
  if (args.integrationId) params.set('integrationId', String(args.integrationId))
  window.location.href = `${baseUrl}/module/integrations/oauth/${args.provider}?${params.toString()}`
}

export function useIntegrationOAuthReturn(args: IntegrationOAuthReturnArgs) {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const toast = useToast()
  const integrationsStore = useIntegrationsStore()

  onMounted(async () => {
    const outcome = route.query.oauth
    if (typeof outcome !== 'string') return
    router.replace({ query: {} })

    if (outcome === 'success') {
      await args.onConnected()
    } else if (outcome === 'switched') {
      await args.onSwitched()
      toast.add({ title: t('integrations.switched'), color: 'success' })
    } else if (outcome === 'switch-not-installed') {
      await integrationsStore.fetchConfig()
      const installUrl = integrationsStore.githubAppInstallUrl
      toast.add({
        title: t('integrations.switchNotInstalled'),
        description: t('integrations.switchNotInstalledDescription'),
        color: 'warning',
        duration: 0,
        actions: installUrl
          ? [{ label: t('integrations.githubAppConfigure'), to: installUrl, target: '_blank', icon: 'i-lucide-external-link' }]
          : undefined,
      })
    } else if (outcome === 'switch-failed') {
      toast.add({ title: t('integrations.switchFailed'), color: 'error' })
    }
  })
}
