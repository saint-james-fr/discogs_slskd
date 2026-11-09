<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { useToast, type ToastTone } from "../composables/use-toast.ts";

const { toasts, dismiss } = useToast();

const toneIcon = (tone: ToastTone): "check" | "alert" | "activity" => {
  switch (tone) {
    case "success":
      return "check";
    case "error":
      return "alert";
    default:
      return "activity";
  }
};
</script>

<template>
  <TransitionGroup name="toast" tag="div" class="toast-host" aria-live="polite" aria-relevant="additions">
    <output
      v-for="item in toasts"
      :key="item.id"
      class="toast"
      :class="item.tone"
      role="status"
    >
      <AppIcon :name="toneIcon(item.tone)" />
      <span class="toast-text">{{ item.message }}</span>
      <button type="button" class="link compact toast-close" aria-label="Dismiss" @click="dismiss(item.id)">
        <AppIcon name="x" />
      </button>
    </output>
  </TransitionGroup>
</template>

<style scoped>
.toast-host {
  position: fixed;
  right: 16px;
  bottom: 52px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  padding: 8px 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 10px;
  background: var(--vibrancy-bar);
  backdrop-filter: saturate(180%) blur(20px);
  -webkit-backdrop-filter: saturate(180%) blur(20px);
  box-shadow: var(--shadow-lg);
  color: var(--fg);
  font-size: 13px;
  pointer-events: auto;
}

.toast.success {
  border-color: var(--ok-line);
}
.toast.error {
  border-color: var(--bad-line);
}

.toast-text {
  flex: 1;
  min-width: 0;
}

.toast-close {
  flex-shrink: 0;
  opacity: 0.7;
}

.toast-enter-active {
  transition:
    transform var(--duration-normal) var(--ease-out),
    opacity var(--duration-normal) var(--ease-out);
}

.toast-leave-active {
  position: absolute;
  transition:
    transform var(--duration-fast) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}

.toast-enter-from,
.toast-leave-to {
  transform: translateX(12px) scale(0.97);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
