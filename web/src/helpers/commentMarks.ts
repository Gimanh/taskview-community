import type { TvComment } from 'taskview-api'
import type { CommentMark, CommentMarkView } from '@/types/comments.types'

export const COMMENT_MARKS: Record<CommentMark, CommentMarkView> = {
  pinned: {
    icon: 'i-lucide-pin',
    offIcon: 'i-lucide-pin-off',
    titleKey: 'comments.pinnedTitle',
    markKey: 'comments.pin',
    unmarkKey: 'comments.unpin',
    limitErrorKey: 'comments.errors.pinLimit',
    failedErrorKey: 'comments.errors.pinFailed',
    testId: 'pinned',
  },
  decision: {
    icon: 'i-lucide-badge-check',
    offIcon: 'i-lucide-badge-x',
    titleKey: 'comments.decisionsTitle',
    markKey: 'comments.decide',
    unmarkKey: 'comments.undecide',
    limitErrorKey: 'comments.errors.decisionLimit',
    failedErrorKey: 'comments.errors.decisionFailed',
    testId: 'decisions',
  },
}

export const COMMENT_MARK_ORDER: CommentMark[] = ['decision', 'pinned']

export const isCommentMarked = (comment: TvComment, mark: CommentMark) =>
  (mark === 'pinned' ? comment.pinnedAt : comment.decidedAt) !== null
