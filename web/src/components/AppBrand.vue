<script setup lang="ts">
const emit = defineEmits<{ home: [] }>();

const onClick = (): void => {
  emit("home");
};
</script>

<template>
  <a class="brand" href="/" aria-label="darksoulseek" @click.prevent="onClick">
    <img class="brand-mark" src="/logo.png" width="28" height="28" alt="" />
    <span class="brand-name">darksoulseek</span>
  </a>
</template>

<style scoped>
.brand {
  display: inline-flex;
  align-items: flex-end;
  gap: 8px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: var(--r-sm);
  text-decoration: none;
  color: var(--fg-2);
  font-weight: 600;
  font-size: 14px;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    background-color var(--duration-fast, 150ms) var(--ease-out, ease),
    color var(--duration-fast, 150ms) var(--ease-out, ease);
}
.brand:hover {
  background: var(--surface-hover);
  color: var(--fg);
}
.brand:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.brand-mark {
  display: block;
  width: 28px;
  height: 28px;
  object-fit: contain;
}
.brand-name {
  padding-bottom: 2px;
  line-height: 1.1;
  letter-spacing: -0.02em;
}
</style>
