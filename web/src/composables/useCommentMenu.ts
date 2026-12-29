import { inject, provide, ref, shallowRef, type InjectionKey } from 'vue'
import type { TvComment } from 'taskview-api'
import { useUserStore } from '@/stores/user.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import type { CommentMenuActions, CommentMenuContext, CommentMenuTarget } from '@/types/comments.types'

const COMMENT_MENU_KEY: InjectionKey<CommentMenuContext> = Symbol('commentMenu')

export function provideCommentMenu(): CommentMenuContext {
  const userStore = useUserStore()
  const { canViewComments, canAddComments, canManageComments, canAddTask } = useGoalPermissions()
  const open = ref(false)
  const target = shallowRef<CommentMenuTarget | null>(null)

  const actionsFor = (comment: TvComment): CommentMenuActions => {
    const imported = !!comment.external
    const ownWritable = !imported && comment.author?.id === userStore.payloadData?.id && canAddComments.value
    return {
      edit: ownWritable,
      pin: canAddComments.value && canViewComments.value,
      decide: canAddComments.value && canViewComments.value,
      createTask: canAddTask.value,
      remove: !imported && (canManageComments.value || ownWritable),
    }
  }
  const hasActions = (comment: TvComment) => Object.values(actionsFor(comment)).some(Boolean)

  const show = (next: CommentMenuTarget) => {
    target.value = next
    open.value = true
  }

  const context = { open, target, actionsFor, hasActions, show }
  provide(COMMENT_MENU_KEY, context)
  return context
}

export function useCommentMenu(): CommentMenuContext {
  const context = inject(COMMENT_MENU_KEY)
  if (!context) throw new Error('useCommentMenu is used outside the comments section')
  return context
}
