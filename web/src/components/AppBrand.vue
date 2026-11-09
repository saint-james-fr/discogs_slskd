<template>
  <div class="brand">
    <img class="brand-mark" src="/logo.png" width="28" height="28" alt="" />
    <span class="brand-name">darksoulseek</span>
  </div>
</template>

<style scoped>
.brand {
  display: inline-flex;
  align-items: flex-end;
  gap: 8px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  color: var(--fg-2);
  font-weight: 600;
  font-size: 14px;
  flex-shrink: 0;
  user-select: none;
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
