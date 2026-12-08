import { computed, type Ref } from 'vue'
import type { TvCommentAuthor } from 'taskview-api'

const HUE_STEP = 137.5

export function useCommentAuthor(author: Ref<TvCommentAuthor | null>) {
  const initial = computed(() => author.value?.name.trim().charAt(0).toUpperCase() || '?')
  const color = computed(() => (author.value ? `hsl(${Math.round((author.value.id * HUE_STEP) % 360)} 52% 46%)` : null))

  return { initial, color }
}
