import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EditorToolbarItem } from '@nuxt/ui'

const itemUi = { leadingIcon: 'size-4' }

export function useCommentEditorToolbar() {
  const { t } = useI18n()

  const toolbarItems = computed<EditorToolbarItem[][]>(() => [
    [
      { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', tooltip: { text: t('comments.toolbar.bold') }, ui: itemUi },
      { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', tooltip: { text: t('comments.toolbar.italic') }, ui: itemUi },
      { kind: 'mark', mark: 'strike', icon: 'i-lucide-strikethrough', tooltip: { text: t('comments.toolbar.strike') }, ui: itemUi },
      { kind: 'mark', mark: 'code', icon: 'i-lucide-code', tooltip: { text: t('comments.toolbar.code') }, ui: itemUi },
    ],
    [
      { kind: 'bulletList', icon: 'i-lucide-list', tooltip: { text: t('comments.toolbar.bulletList') }, ui: itemUi },
      { kind: 'orderedList', icon: 'i-lucide-list-ordered', tooltip: { text: t('comments.toolbar.orderedList') }, ui: itemUi },
      { kind: 'blockquote', icon: 'i-lucide-text-quote', tooltip: { text: t('comments.toolbar.quote') }, ui: itemUi },
      { kind: 'codeBlock', icon: 'i-lucide-square-code', tooltip: { text: t('comments.toolbar.codeBlock') }, ui: itemUi },
      { kind: 'link', icon: 'i-lucide-link', tooltip: { text: t('comments.toolbar.link') }, ui: itemUi },
    ],
  ])

  return { toolbarItems }
}
