<template>
  <div
    class="comment-editor rounded-xl border border-default bg-default"
    @keydown.meta.enter.capture.prevent.stop="trySubmit"
    @keydown.ctrl.enter.capture.prevent.stop="trySubmit"
    @keydown.esc="onEscape"
  >
    <slot name="context" />
    <UEditor
      ref="editorRef"
      #default="{ editor }"
      v-model="content"
      content-type="html"
      :placeholder="{ placeholder, mode: 'firstLine' }"
      :starter-kit="starterKit"
      :image="false"
      :autofocus="autofocus ? 'end' : false"
      :ui="{ content: 'min-h-16' }"
      @update:model-value="measure"
    >
      <UEditorToolbar
        :editor="editor"
        :items="toolbarItems"
        color="neutral"
        variant="soft"
        active-color="primary"
        active-variant="soft"
        class="border-b border-default overflow-x-auto"
        :ui="{ base: 'p-1' }"
      />
      <UEditorMentionMenu
        :editor="editor"
        :items="mentionItems"
      />
    </UEditor>

    <div
      v-if="files.length > 0"
      class="flex flex-wrap gap-1.5 px-3 pb-2"
      data-testid="comment-draft-files"
    >
      <UBadge
        v-for="file in files"
        :key="file.id"
        color="neutral"
        variant="soft"
        class="max-w-full gap-1"
      >
        <UIcon
          :name="iconOf(file.mimeType)"
          class="size-3.5 shrink-0"
        />
        <span class="truncate">{{ file.name }}</span>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="soft"
          size="xs"
          class="p-0"
          :aria-label="t('comments.removeFile')"
          @click="files = files.filter((item) => item.id !== file.id)"
        />
      </UBadge>
    </div>

    <slot name="options" />

    <div class="flex items-center gap-2 px-2 py-1.5 border-t border-default">
      <CommentEditorAttach
        v-if="canAttach"
        v-model:files="files"
        :goal-id="goalId"
        :max-files="limits.maxFiles"
      />
      <span class="flex-1" />
      <span
        v-if="charsLeft <= counterFrom"
        class="text-xs"
        :class="charsLeft < 0 ? 'text-error' : 'text-dimmed'"
        data-testid="comment-counter"
      >
        {{ charsLeft < 0 ? t('comments.tooLong', { count: -charsLeft }) : t('comments.charsLeft', { count: charsLeft }) }}
      </span>
      <UButton
        v-if="cancellable"
        :label="t('common.cancel')"
        color="neutral"
        variant="soft"
        size="xs"
        data-testid="comment-cancel"
        @click="emit('cancel')"
      />
      <UButton
        :label="submitLabel"
        :loading="pending"
        :disabled="!canSubmit"
        variant="soft"
        size="xs"
        data-testid="comment-submit"
        @click="trySubmit"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EditorMentionMenuItem } from '@nuxt/ui'
import { useCommentsStore } from '@/stores/comments.store'
import { useUserStore } from '@/stores/user.store'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import { useCommentEditorToolbar } from '@/composables/useCommentEditorToolbar'
import { useFileKind } from '@/composables/useFileKind'
import { useMentionSpacing } from '@/composables/useMentionSpacing'
import type { CommentEditorFile, CommentEditorSubmit } from '@/types/comments.types'
import CommentEditorAttach from './CommentEditorAttach.vue'

const props = defineProps<{
  taskId: number
  goalId: number
  placeholder: string
  submitLabel: string
  submit: CommentEditorSubmit
  initialBody?: string
  initialFiles?: CommentEditorFile[]
  autofocus?: boolean
  cancellable?: boolean
}>()

const emit = defineEmits<{
  cancel: []
}>()

const starterKit = { heading: false, horizontalRule: false, link: { openOnClick: false } } as const

const { t } = useI18n()
const commentsStore = useCommentsStore()
const userStore = useUserStore()
const { canViewFiles } = useGoalPermissions()
const { toolbarItems } = useCommentEditorToolbar()
const { iconOf } = useFileKind()

const editorRef = useTemplateRef('editorRef')
const content = ref(props.initialBody ?? '')
const files = ref<CommentEditorFile[]>([...(props.initialFiles ?? [])])
const textLength = ref(0)
const pending = ref(false)

const limits = computed(() => commentsStore.limits)
const charsLeft = computed(() => limits.value.maxBodyLength - textLength.value)
const counterFrom = computed(() => Math.round(limits.value.maxBodyLength * 0.1))
const canAttach = computed(() => canViewFiles.value && limits.value.maxFiles > 0)
const canSubmit = computed(
  () => !pending.value && charsLeft.value >= 0 && files.value.length <= limits.value.maxFiles && (textLength.value > 0 || files.value.length > 0),
)

const mentionItems = computed<EditorMentionMenuItem[]>(() =>
  commentsStore
    .mentionableFor(props.taskId)
    .filter((user) => user.userId !== userStore.payloadData?.id)
    .map((user) => ({ id: user.userId, label: user.name })),
)

function measure() {
  textLength.value = editorRef.value?.editor?.getText({ blockSeparator: '' }).trim().length ?? 0
}

onMounted(() => {
  measure()
  useMentionSpacing(editorRef.value?.editor)
})

defineExpose({
  focus: () => editorRef.value?.editor?.commands.focus('end'),
})

function onEscape(event: KeyboardEvent) {
  if (!props.cancellable) return
  event.stopPropagation()
  emit('cancel')
}

async function trySubmit() {
  if (!canSubmit.value) return
  pending.value = true
  const sent = await props.submit({
    body: textLength.value > 0 ? content.value : '',
    fileIds: files.value.map((file) => file.id),
  })
  pending.value = false
  if (!sent) return
  editorRef.value?.editor?.commands.clearContent(true)
  content.value = ''
  files.value = []
  measure()
}
</script>

<style scoped>
.comment-editor :deep(.tiptap) {
  padding: 0.5rem 0.75rem;
  outline: none;
  font-size: 1rem;
}

.comment-editor :deep(.tiptap p.is-editor-empty:first-child::before) {
  color: var(--ui-text-dimmed);
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}

.comment-editor :deep(.tiptap .mention) {
  color: var(--ui-primary);
  font-weight: 500;
}
</style>
