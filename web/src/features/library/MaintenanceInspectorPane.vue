<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import UiIconButton from "@/shared/ui/UiIconButton.vue";

const { open, title, subtitle } = defineProps<{
  open: boolean;
  title: string;
  subtitle?: string;
}>();

const emit = defineEmits<{
  close: [];
}>();

const aside = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;

watch(
  () => open,
  async (isOpen) => {
    if (isOpen) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      await nextTick();
      aside.value?.focus();
    } else if (opener) {
      opener.focus();
      opener = null;
    }
  },
);
</script>

<template>
  <Teleport to="body">
    <Transition name="sources-pane">
      <div v-if="open" class="pane-layer">
        <button type="button" class="scrim" aria-label="Dismiss" @click="emit('close')" />
        <aside
          ref="aside"
          class="pane"
          role="complementary"
          :aria-label="title"
          tabindex="-1"
          @keydown.esc.stop="emit('close')"
        >
          <header class="pane-head">
            <div>
              <h2 class="summary">{{ title }}</h2>
              <p v-if="subtitle" class="subtitle">{{ subtitle }}</p>
            </div>
            <UiIconButton icon="x" label="Close" @click="emit('close')" />
          </header>
          <div class="body">
            <slot />
          </div>
          <footer v-if="$slots.footer" class="pane-foot">
            <slot name="footer" />
          </footer>
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="../release/release-sources-pane.css"></style>

<style scoped>
.subtitle {
  margin: var(--space-2xs) 0 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-body);
}

.body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-md);
  min-height: 0;
  overflow: auto;
}

/* Same chrome as release Sources pane: hairline, then actions on the right. */
.pane-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-sm);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}
</style>
