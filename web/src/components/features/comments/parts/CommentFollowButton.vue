<template>
  <UTooltip :text="following ? t('comments.unfollowHint') : t('comments.followHint')">
    <UButton
      :icon="following ? 'i-lucide-bell-ring' : 'i-lucide-bell'"
      :label="following ? t('comments.following') : t('comments.follow')"
      :color="following ? 'primary' : 'neutral'"
      :loading="pending"
      variant="soft"
      size="xs"
      :aria-pressed="following"
      :aria-label="following ? t('comments.following') : t('comments.follow')"
      :ui="compact ? { label: 'hidden @md:inline' } : undefined"
      data-testid="comments-follow"
      @click="toggle"
    />
  </UTooltip>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCommentsStore } from '@/stores/comments.store'

const props = defineProps<{
  taskId: number
  compact?: boolean
}>()

const { t } = useI18n()
const toast = useToast()
const commentsStore = useCommentsStore()

const pending = ref(false)
const following = computed(() => commentsStore.isFollowing(props.taskId))

async function toggle() {
  pending.value = true
  const done = await commentsStore.setFollowing({ taskId: props.taskId, following: !following.value })
  pending.value = false
  if (!done) toast.add({ title: t('comments.errors.followFailed'), color: 'error' })
}
</script>
