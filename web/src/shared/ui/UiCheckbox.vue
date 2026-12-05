<script setup lang="ts">
import { useSplitAttrs } from "./split-attrs";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

defineProps<{
  label: string;
  /** Keeps the label for screen readers but doesn't show it, when the row around it already says it. */
  hideLabel?: boolean;
  disabled?: boolean;
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<boolean>({ required: true });

const { root, control } = useSplitAttrs();
</script>

<template>
  <label
    class="checkbox inline-flex items-center gap-sm data-[disabled]:text-fg-3 max-shell:min-h-(--size-tap) max-shell:min-w-(--size-tap) max-shell:justify-center"
    :data-disabled="disabled ? 'true' : undefined"
    v-bind="root"
  >
    <input
      v-bind="control"
      v-model="model"
      class="box m-0 size-(--size-icon-md) accent-accent"
      type="checkbox"
      :disabled="disabled"
    />
    <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
    <span v-else>{{ label }}</span>
  </label>
</template>
