<template>
  <UDropdownMenu
    v-if="target"
    v-model:open="open"
    :items="menuItems"
    :content="menuContent"
    :ui="{ content: 'rounded-2xl max-w-72', item: 'items-center before:rounded-xl', itemLeadingIcon: 'size-4' }"
  >
    <template #readonly-label>
      <span
        class="whitespace-normal font-normal text-muted"
        data-testid="comment-readonly-label"
      >{{ readOnlyLabel }}</span>
    </template>
  </UDropdownMenu>

  <CommentDeleteDialog
    v-model:open="deleteOpen"
    :warning="deleteWarning"
    @confirm="remove"
  />
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { TvComment } from 'taskview-api'
import { useCommentsStore } from '@/stores/comments.store'
import { useCommentActions } from '@/composables/useCommentActions'
import { useCommentMenu } from '@/composables/useCommentMenu'
import { COMMENT_MARKS, isCommentMarked } from '@/helpers/commentMarks'
import type { CommentMark } from '@/types/comments.types'
import { INTEGRATION_PROVIDERS } from '@/components/features/integrations/integrationProviders'
import CommentDeleteDialog from './CommentDeleteDialog.vue'

const emit = defineEmits<{
  edit: [comment: TvComment]
}>()

const { t } = useI18n()
const toast = useToast()
const commentsStore = useCommentsStore()
const { open, target, actionsFor } = useCommentMenu()
const { setMark, createTask } = useCommentActions()

const deleteOpen = ref(false)
const deleting = shallowRef<TvComment | null>(null)
let picked = false

const menuContent = computed(() => ({
  align: 'end' as const,
  reference: target.value?.anchor,
  onCloseAutoFocus: (event: Event) => {
    event.preventDefault()
    if (!picked) target.value?.anchor.focus()
    picked = false
  },
}))

const readOnlyLabel = computed(() => {
  const external = target.value?.comment.external
  return external ? t('comments.external.readOnly', { provider: INTEGRATION_PROVIDERS[external.provider].label }) : ''
})

const menuItems = computed<DropdownMenuItem[]>(() => {
  const comment = target.value?.comment
  if (!comment) return []
  const can = actionsFor(comment)
  const pick = (action: () => void) => () => {
    picked = true
    action()
  }
  const items: DropdownMenuItem[] = []
  if (comment.external) {
    items.push({ type: 'label', slot: 'readonly', label: readOnlyLabel.value, icon: INTEGRATION_PROVIDERS[comment.external.provider].icon })
  }
  if (can.edit) items.push({ label: t('common.edit'), icon: 'i-lucide-pencil', onSelect: pick(() => emit('edit', comment)) })
  const markItem = (mark: CommentMark): DropdownMenuItem => {
    const view = COMMENT_MARKS[mark]
    const marked = isCommentMarked(comment, mark)
    return {
      label: t(marked ? view.unmarkKey : view.markKey),
      icon: marked ? view.offIcon : view.icon,
      onSelect: () => void setMark({ comment, mark, marked: !marked }),
    }
  }
  if (can.pin) items.push(markItem('pinned'))
  if (can.decide) items.push(markItem('decision'))
  if (can.createTask) items.push({ label: t('comments.createTask'), icon: 'i-lucide-list-plus', onSelect: () => void createTask(comment) })
  if (can.remove) {
    items.push({
      label: t('common.delete'),
      icon: 'i-lucide-trash-2',
      color: 'error',
      onSelect: pick(() => {
        deleting.value = comment
        deleteOpen.value = true
      }),
    })
  }
  return items
})

const deleteWarning = computed(() => {
  const outbound = deleting.value?.outbound
  if (!outbound) return null
  const provider = INTEGRATION_PROVIDERS[outbound.provider].label
  if (outbound.deleteFollows) return t('comments.outbound.deleteWarning', { provider })
  const copyStays = !!outbound.url && (outbound.status === 'posted' || outbound.status === 'failed')
  return copyStays ? t('comments.outbound.deleteCopyStays', { provider }) : null
})

async function remove() {
  const comment = deleting.value
  if (!comment) return
  const done = await commentsStore.remove({ taskId: comment.taskId, commentId: comment.id, parentId: comment.parentId })
  if (!done) toast.add({ title: t('comments.errors.deleteFailed'), color: 'error' })
}
</script>
