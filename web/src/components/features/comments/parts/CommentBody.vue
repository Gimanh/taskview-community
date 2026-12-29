<template>
  <div
    class="comment-body text-sm break-words min-w-0"
    data-testid="comment-body"
  >
    <!-- eslint-disable vue/no-v-html -->
    <div v-html="html" />
    <!-- eslint-enable vue/no-v-html -->
    <p v-if="continuedUrl && provider">
      <UButton
        :href="continuedUrl"
        target="_blank"
        rel="noopener noreferrer"
        variant="link"
        color="primary"
        size="sm"
        trailing-icon="i-lucide-external-link"
        class="p-0"
        data-testid="comment-continued-link"
      >
        {{ t('comments.external.continued', { provider }) }}
      </UButton>
    </p>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{
  html: string
  continuedUrl?: string | null
  provider?: string
}>()

const { t } = useI18n()
</script>

<style scoped>
.comment-body :deep(p) {
  line-height: 1.5rem;
}

.comment-body :deep(* + p),
.comment-body :deep(* + ul),
.comment-body :deep(* + ol),
.comment-body :deep(* + blockquote),
.comment-body :deep(* + pre),
.comment-body :deep(* + table),
.comment-body :deep(* + h1),
.comment-body :deep(* + h2),
.comment-body :deep(* + h3),
.comment-body :deep(* + h4),
.comment-body :deep(* + h5),
.comment-body :deep(* + h6) {
  margin-top: 0.5rem;
}

.comment-body :deep(h1),
.comment-body :deep(h2),
.comment-body :deep(h3),
.comment-body :deep(h4),
.comment-body :deep(h5),
.comment-body :deep(h6) {
  font-weight: 600;
  line-height: 1.375;
}

.comment-body :deep(h1) {
  font-size: 1.125rem;
}

.comment-body :deep(h2) {
  font-size: 1rem;
}

.comment-body :deep(h3),
.comment-body :deep(h4),
.comment-body :deep(h5),
.comment-body :deep(h6) {
  font-size: 0.875rem;
}

.comment-body :deep(h6) {
  color: var(--ui-text-muted);
}

.comment-body :deep(ul) {
  list-style: disc;
  padding-left: 1.25rem;
}

.comment-body :deep(ol) {
  list-style: decimal;
  padding-left: 1.25rem;
}

.comment-body :deep(blockquote) {
  border-left: 2px solid var(--ui-border-accented);
  padding-left: 0.75rem;
  color: var(--ui-text-muted);
}

.comment-body :deep(code) {
  font-size: 0.8125rem;
  padding: 0.0625rem 0.25rem;
  border-radius: 0.25rem;
  background: var(--ui-bg-accented);
}

.comment-body :deep(pre) {
  padding: 0.5rem 0.75rem;
  border-radius: 0.5rem;
  background: var(--ui-bg-accented);
  overflow-x: auto;
  max-width: 100%;
}

.comment-body :deep(pre code) {
  padding: 0;
  background: none;
}

.comment-body :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
}

.comment-body :deep(th),
.comment-body :deep(td) {
  min-width: 6rem;
  max-width: 20rem;
  border: 1px solid var(--ui-border-accented);
  padding: 0.25rem 0.5rem;
  text-align: left;
  vertical-align: top;
  overflow-wrap: normal;
  word-break: normal;
}

.comment-body :deep(th) {
  font-weight: 600;
  white-space: nowrap;
  background: var(--ui-bg-accented);
}

.comment-body :deep(hr) {
  margin: 0.75rem 0;
  border: 0;
  border-top: 1px solid var(--ui-border-accented);
}

.comment-body :deep(del),
.comment-body :deep(s) {
  text-decoration: line-through;
}

.comment-body :deep(a) {
  color: var(--ui-primary);
  text-decoration: underline;
}

.comment-body :deep(.mention) {
  color: var(--ui-primary);
  font-weight: 500;
}
</style>
