import type { IntegrationAuthType, IntegrationProvider } from 'taskview-api'

export type IntegrationOAuthStartArgs = {
  provider: IntegrationProvider
  projectId: number
  authType?: IntegrationAuthType
  integrationId?: number
}

export type IntegrationOAuthReturnArgs = {
  onConnected: () => void | Promise<void>
  onSwitched: () => void | Promise<void>
}
