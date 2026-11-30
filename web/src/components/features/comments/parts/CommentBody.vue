<template>
  <!-- eslint-disable vue/no-v-html -->
  <div
    class="comment-body text-sm break-words"
    data-testid="comment-body"
    v-html="html"
  />
  <!-- eslint-enable vue/no-v-html -->
</template>

<script setup lang="ts">
defineProps<{
  html: string
}>()
</script>

<style scoped>
.comment-body :deep(p) {
  line-height: 1.5rem;
}

.comment-body :deep(* + p),
.comment-body :deep(* + ul),
.comment-body :deep(* + ol),
.comment-body :deep(* + blockquote),
.comment-body :deep(* + pre) {
  margin-top: 0.5rem;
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
}

.comment-body :deep(pre code) {
  padding: 0;
  background: none;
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
