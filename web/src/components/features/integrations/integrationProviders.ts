import type { IntegrationItem, IntegrationProvider } from 'taskview-api'
import type { IntegrationProviderMeta } from './integrationProviders.types'

export const INTEGRATION_PROVIDERS: Record<IntegrationProvider, IntegrationProviderMeta> = {
  github: { label: 'GitHub', icon: 'i-mdi-github' },
  gitlab: { label: 'GitLab', icon: 'i-mdi-gitlab' },
  gitea: { label: 'Gitea', icon: 'i-tv-gitea' },
}

export const GITHUB_APP_LABEL = 'GitHub App'

export const integrationLabel = (integration: IntegrationItem): string =>
  integration.authType === 'github_app' ? GITHUB_APP_LABEL : INTEGRATION_PROVIDERS[integration.provider].label
