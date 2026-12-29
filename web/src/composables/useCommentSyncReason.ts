import { useI18n } from 'vue-i18n'
import type { IntegrationCommentSyncReason } from 'taskview-api'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import type { CommentSyncReasonArgs } from '@/types/comments.types'

const KNOWN_REASONS: ReadonlySet<IntegrationCommentSyncReason> = new Set([
  'rate_limited',
  'no_access',
  'provider_error',
  'too_many_comments',
  'budget_exceeded',
  'interrupted',
])

export function useCommentSyncReason() {
  const { t } = useI18n()

  const reasonText = (args: CommentSyncReasonArgs): string => {
    const key = args.reason && KNOWN_REASONS.has(args.reason) ? args.reason : 'unknown'
    return t(`integrations.commentSyncReasons.${key}`, { provider: INTEGRATION_PROVIDERS[args.provider].label })
  }

  return { reasonText }
}
