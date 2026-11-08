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
  align-items: center;
  gap: 8px;
  text-decoration: none;
  color: var(--text);
  font-weight: 600;
  font-size: 15px;
  flex-shrink: 0;
}
.brand-mark {
  display: block;
  width: 28px;
  height: 28px;
  object-fit: contain;
}
.brand-name {
  letter-spacing: -0.02em;
}
</style>
