export type IntegrationCommentSettingField = 'sendComments' | 'composerDefaultOn'

export type IntegrationCommentSettingChange = {
  field: IntegrationCommentSettingField
  value: boolean
}
