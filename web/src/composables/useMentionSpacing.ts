import type { Editor } from '@tiptap/vue-3'

type InsertedSlice = { content: { descendants: (visit: (node: { type: { name: string } }) => void) => void } }

export function useMentionSpacing(editor: Editor | undefined) {
  editor?.on('transaction', ({ transaction }) => {
    if (!transaction.docChanged || !editor.isFocused) return
    const { $from } = editor.state.selection
    if ($from.nodeBefore?.type.name !== 'mention' || $from.nodeAfter?.text?.startsWith(' ')) return

    const inserted = transaction.steps.some((step) => {
      let found = false
      ;(step as { slice?: InsertedSlice }).slice?.content.descendants((node) => {
        if (node.type.name === 'mention') found = true
      })
      return found
    })
    if (inserted) editor.commands.insertContent(' ')
  })
}
