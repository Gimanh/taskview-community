<template>
  <div
    class="flex flex-wrap gap-1.5"
    data-testid="comment-files"
  >
    <UButton
      v-for="file in files"
      :key="file.id"
      :icon="iconOf(file.mimeType)"
      color="neutral"
      variant="soft"
      size="xs"
      class="max-w-full"
      data-testid="comment-file"
      @click="actions.open(file)"
    >
      <span class="truncate">{{ file.name }}</span>
      <span class="text-dimmed shrink-0">{{ formatBytes(file.sizeBytes) }}</span>
    </UButton>

    <FilesViewer
      v-model:index="actions.viewerIndex.value"
      :files="files"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, toRef } from 'vue'
import type { TvFile } from 'taskview-api'
import { useFileKind } from '@/composables/useFileKind'
import { useFileActions } from '@/composables/useFileActions'
import FilesViewer from '@/components/features/files/FilesViewer.vue'

const props = defineProps<{
  files: TvFile[]
}>()

const { iconOf, formatBytes } = useFileKind()
const actions = useFileActions({ files: toRef(props, 'files'), taskId: ref(null) })
</script>
