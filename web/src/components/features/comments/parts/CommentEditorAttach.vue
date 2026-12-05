<template>
  <div>
    <UDropdownMenu :items="menuItems">
      <UTooltip :text="full ? t('comments.filesLimit', { count: maxFiles }) : t('comments.attach')">
        <UButton
          icon="i-lucide-paperclip"
          color="neutral"
          variant="soft"
          size="xs"
          :loading="uploading"
          :disabled="full"
          :aria-label="t('comments.attach')"
          data-testid="comment-attach"
        />
      </UTooltip>
    </UDropdownMenu>

    <input
      v-if="canUpload"
      ref="input"
      type="file"
      multiple
      class="hidden"
      data-testid="comment-file-input"
      @change="onPicked"
    />

    <FilePickerDialog
      v-model:open="pickerOpen"
      :goal-id="goalId"
      :excluded-ids="files.map((file) => file.id)"
      @select="addExisting"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui'
import { $tvApi } from '@/plugins/axios'
import { logError } from '@/helpers/Helper'
import { useFilesStore } from '@/stores/files.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import type { CommentEditorFile } from '@/types/comments.types'
import FilePickerDialog from '@/components/features/files/parts/FilePickerDialog.vue'

const props = defineProps<{
  goalId: number
  maxFiles: number
}>()

const files = defineModel<CommentEditorFile[]>('files', { required: true })

const { t } = useI18n()
const toast = useToast()
const filesStore = useFilesStore()
const { canManageFiles } = useGoalPermissions()

const input = useTemplateRef<HTMLInputElement>('input')
const pickerOpen = ref(false)
const uploading = ref(false)

const full = computed(() => files.value.length >= props.maxFiles)
const canUpload = computed(() => canManageFiles.value && filesStore.storageEnabled)

const menuItems = computed<DropdownMenuItem[]>(() => [
  { label: t('files.chooseFromProject'), icon: 'i-lucide-folder-search', onSelect: () => (pickerOpen.value = true) },
  ...(canUpload.value ? [{ label: t('files.upload'), icon: 'i-lucide-upload', onSelect: () => input.value?.click() }] : []),
])

void filesStore.fetchStorageStatus()

function add(added: CommentEditorFile[]) {
  const known = new Set(files.value.map((file) => file.id))
  const fresh = added.filter((file) => !known.has(file.id))
  const room = Math.max(0, props.maxFiles - files.value.length)
  if (fresh.length > room) toast.add({ title: t('comments.filesLimit', { count: props.maxFiles }), color: 'warning' })
  files.value = [...files.value, ...fresh.slice(0, room)]
}

async function addExisting(fileIds: string[]) {
  const found = await Promise.all(fileIds.map((fileId) => $tvApi.files.getById(fileId).catch(logError)))
  add(found.filter((file) => !!file))
}

async function onPicked(event: Event) {
  const target = event.target as HTMLInputElement
  const picked = [...(target.files ?? [])]
  target.value = ''
  if (!canUpload.value) return
  const room = Math.max(0, props.maxFiles - files.value.length)
  if (picked.length > room) toast.add({ title: t('comments.filesLimit', { count: props.maxFiles }), color: 'warning' })

  uploading.value = true
  for (const file of picked.slice(0, room)) {
    const outcome = await filesStore.uploadQuietly({ goalId: props.goalId, taskId: null, file })
    if (outcome.file) add([outcome.file])
    else toast.add({ title: t(outcome.errorKey ?? 'comments.errors.uploadFailed'), color: 'error' })
  }
  uploading.value = false
}
</script>
