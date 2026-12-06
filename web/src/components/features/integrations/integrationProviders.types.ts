import type { IntegrationAuthType, IntegrationProvider } from 'taskview-api'

export type IntegrationProviderMeta = {
  label: string
  icon: string
}

export type IntegrationOAuthStartArgs = {
  provider: IntegrationProvider
  authType?: IntegrationAuthType
}
