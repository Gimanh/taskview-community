import { nextTick, ref, watch } from 'vue'
import type { UseCommentScrollArgs } from '@/types/comments.types'

const NEAR_BOTTOM_PX = 80

export function useCommentScroll(args: UseCommentScrollArgs) {
  const atBottom = ref(true)
  let extending = false

  const isAtBottom = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX

  const toBottom = () => {
    const box = args.scroller.value
    if (box) box.scrollTop = box.scrollHeight
  }

  watch(args.scroller, (box, _previous, onCleanup) => {
    if (!box) return
    toBottom()
    const onScroll = () => {
      atBottom.value = isAtBottom(box)
      if (atBottom.value && args.hasNewer.value) void loadNewer()
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    onCleanup(() => box.removeEventListener('scroll', onScroll))
  })

  watch(args.newestId, async (id, previous) => {
    if (id <= previous || !atBottom.value || extending || args.hasNewer.value) return
    await nextTick()
    toBottom()
  })

  watch(
    args.newestId,
    () => {
      const box = args.scroller.value
      if (box && args.hasNewer.value && box.scrollHeight <= box.clientHeight) void loadNewer()
    },
    { flush: 'post' },
  )

  async function loadOlder() {
    const box = args.scroller.value
    const before = box?.scrollHeight ?? 0
    await args.loadOlder()
    await nextTick()
    if (box) box.scrollTop += box.scrollHeight - before
  }

  async function loadNewer() {
    if (extending) return
    extending = true
    await args.loadNewer()
    await nextTick()
    extending = false
  }

  async function toLatest() {
    if (args.hasNewer.value && !(await args.loadLatest())) return
    await nextTick()
    toBottom()
  }

  return { atBottom, loadOlder, toBottom, toLatest }
}
