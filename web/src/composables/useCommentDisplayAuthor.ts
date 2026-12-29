import { computed, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TvComment } from 'taskview-api'
import { useUserStore } from '@/stores/user.store'

const HUE_STEP = 137.5

const loadedAvatars = reactive(new Set<string>())
const requestedAvatars = new Set<string>()

function preloadAvatar(url: string) {
  if (requestedAvatars.has(url)) return
  requestedAvatars.add(url)
  const image = new Image()
  image.referrerPolicy = 'no-referrer'
  image.onload = () => loadedAvatars.add(url)
  image.onerror = () => requestedAvatars.delete(url)
  image.src = url
}

function hueOfText(text: string): number {
  let hash = 0
  for (const char of text) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) | 0
  return Math.abs(hash) % 360
}

export function useCommentAuthorName() {
  const { t } = useI18n()
  const userStore = useUserStore()

  const isOwn = (comment: TvComment) => !comment.external && !!comment.author && comment.author.id === userStore.payloadData?.id
  const plainNameOf = (comment: TvComment): string =>
    comment.external ? comment.external.login : (comment.author?.name ?? t('comments.deletedUser'))
  const nameOf = (comment: TvComment): string => (isOwn(comment) ? t('comments.you') : plainNameOf(comment))

  return { isOwn, nameOf, plainNameOf }
}

export function useCommentDisplayAuthor(comment: () => TvComment) {
  const { isOwn, nameOf, plainNameOf } = useCommentAuthorName()

  const own = computed(() => isOwn(comment()))
  const name = computed(() => nameOf(comment()))
  const initial = computed(() => plainNameOf(comment()).trim().charAt(0).toUpperCase() || '?')
  const color = computed(() => {
    const { external, author } = comment()
    if (external) return `hsl(${hueOfText(`${external.provider}:${external.login}`)} 52% 46%)`
    return author ? `hsl(${Math.round((author.id * HUE_STEP) % 360)} 52% 46%)` : null
  })
  const sourceAvatar = computed(() => comment().external?.avatarUrl ?? null)
  const avatarUrl = computed(() => (sourceAvatar.value && loadedAvatars.has(sourceAvatar.value) ? sourceAvatar.value : undefined))

  watch(sourceAvatar, (url) => url && preloadAvatar(url), { immediate: true })

  return { own, name, initial, color, avatarUrl }
}
