<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import UiIcon from "./UiIcon.vue";

export type MultiSelectOption = {
  value: string;
  label: string;
  /** A count or other quiet suffix shown at the end of the option row. */
  detail?: string;
};

const {
  options,
  label,
  placeholder = "Select…",
  size = "md",
} = defineProps<{
  options: readonly MultiSelectOption[];
  label: string;
  placeholder?: string;
  size?: "sm" | "md";
}>();

const model = defineModel<string[]>({ required: true });

const field = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const open = ref(false);
const query = ref("");
const active = ref(0);
const id = `multi-${Math.random().toString(36).slice(2, 9)}`;
const listId = `${id}-options`;
const inputId = `${id}-input`;

const selected = computed(() => new Set(model.value));

/** A saved value that the current facets no longer contain still needs a chip and an option. */
const allOptions = computed((): MultiSelectOption[] => {
  const missing = model.value
    .filter((value) => !options.some((option) => option.value === value))
    .map((value) => ({ value, label: value }));
  return [...options, ...missing];
});

const labelOf = (value: string) => allOptions.value.find((option) => option.value === value)?.label ?? value;

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return needle === ""
    ? allOptions.value
    : allOptions.value.filter(
        (option) =>
          option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
      );
});

const optionId = (index: number) => `${listId}-${String(index)}`;

const openList = () => {
  open.value = true;
  void nextTick(() => input.value?.focus());
};

const closeList = () => {
  open.value = false;
  query.value = "";
  active.value = 0;
};

const toggle = (value: string) => {
  model.value = selected.value.has(value)
    ? model.value.filter((current) => current !== value)
    : [...model.value, value];
  query.value = "";
  active.value = 0;
  void nextTick(() => input.value?.focus());
};

const remove = (value: string) => {
  model.value = model.value.filter((current) => current !== value);
};

const clear = () => {
  model.value = [];
};

const onOutside = (event: PointerEvent) => {
  const target = event.target;
  if (target instanceof Node && field.value?.contains(target)) {
    return;
  }
  closeList();
};

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener("pointerdown", onOutside);
  } else {
    document.removeEventListener("pointerdown", onOutside);
  }
});

watch(filtered, () => {
  active.value = 0;
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutside);
});

const onKeydown = (event: KeyboardEvent) => {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      open.value = true;
      active.value = Math.min(active.value + 1, Math.max(0, filtered.value.length - 1));
      break;
    case "ArrowUp":
      event.preventDefault();
      open.value = true;
      active.value = Math.max(0, active.value - 1);
      break;
    case "Enter": {
      event.preventDefault();
      const option = filtered.value[active.value];
      if (open.value && option !== undefined) {
        toggle(option.value);
      } else {
        openList();
      }
      break;
    }
    case "Escape":
      event.preventDefault();
      closeList();
      break;
    case "Backspace":
      if (query.value === "" && model.value.length > 0) {
        event.preventDefault();
        model.value = model.value.slice(0, -1);
      }
      break;
    case "Tab":
      closeList();
      break;
    default:
      break;
  }
};
</script>

<template>
  <div ref="field" class="field" :data-size="size">
    <label :for="inputId" class="label">{{ label }}</label>
    <div
      class="control"
      :data-open="open ? 'true' : undefined"
      :data-active="model.length > 0 ? 'true' : undefined"
      @click="openList"
    >
      <span v-for="value in model" :key="value" class="chip">
        <span class="chip-label">{{ labelOf(value) }}</span>
        <button
          type="button"
          class="chip-remove"
          :aria-label="`Remove ${labelOf(value)}`"
          @click.stop="remove(value)"
        >
          <UiIcon name="x" size="sm" />
        </button>
      </span>
      <input
        :id="inputId"
        ref="input"
        v-model="query"
        class="search"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        :aria-expanded="open"
        :aria-controls="listId"
        :aria-activedescendant="open && filtered.length > 0 ? optionId(active) : undefined"
        :placeholder="model.length === 0 ? placeholder : 'Add…'"
        @keydown="onKeydown"
        @focus="open = true"
        @click.stop="openList"
      />
      <UiIcon class="chevron" name="chevron-up-down" size="sm" />
    </div>
    <div v-if="open" class="popover">
      <p v-if="filtered.length === 0" class="empty">No matches.</p>
      <ul v-else :id="listId" class="options" role="listbox" aria-multiselectable="true">
        <li
          v-for="(option, index) in filtered"
          :id="optionId(index)"
          :key="option.value"
          class="option"
          role="option"
          :aria-selected="selected.has(option.value)"
          :data-active="index === active ? 'true' : undefined"
          @mouseenter="active = index"
          @pointerdown.prevent="toggle(option.value)"
        >
          <span class="check"><UiIcon v-if="selected.has(option.value)" name="check" size="sm" /></span>
          <span class="option-label">{{ option.label }}</span>
          <span v-if="option.detail" class="detail">{{ option.detail }}</span>
        </li>
      </ul>
      <div class="footer">
        <span>{{ model.length }} selected</span>
        <button type="button" class="clear" @click.stop="clear">Clear</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.field {
  position: relative;
  display: grid;
  gap: var(--space-xs);
  min-width: 0;
}

.label {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2xs);
  min-height: var(--size-control-md);
  padding: var(--space-2xs) var(--space-sm);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  cursor: text;
  transition:
    border-color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}

.field[data-size="sm"] .control {
  min-height: var(--size-control-sm);
}

.control[data-active] {
  border-color: var(--color-accent-line);
  background-color: var(--color-accent-soft);
}

.control[data-open] {
  border-color: var(--color-focus);
  box-shadow: var(--shadow-focus);
}

.chip {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: var(--space-2xs);
  padding-block: var(--space-2xs);
  padding-inline: var(--space-sm) var(--space-2xs);
  border: var(--border-hairline) solid var(--color-accent-line);
  border-radius: var(--radius-pill);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip-remove {
  display: inline-grid;
  place-items: center;
  width: var(--size-icon-md);
  height: var(--size-icon-md);
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background-color: transparent;
  color: inherit;
  cursor: pointer;
}

.chip-remove:hover {
  background-color: var(--color-hover);
}

.search {
  flex: 1 1 var(--space-3xl);
  min-width: var(--space-2xl);
  border: 0;
  outline: none;
  background-color: transparent;
  color: var(--color-fg);
  font-size: var(--font-size-body);
}

.search::placeholder {
  color: var(--color-fg-3);
}

.chevron {
  margin-inline-start: auto;
  color: var(--color-fg-3);
  pointer-events: none;
}

.popover {
  position: absolute;
  z-index: var(--z-overlay);
  inset-block-start: calc(100% + var(--space-xs));
  inset-inline: 0;
  display: grid;
  max-height: 18rem;
  overflow: auto;
  padding: var(--space-xs);
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.options {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.option {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.option[data-active="true"] {
  background-color: var(--color-hover);
}

.check {
  display: inline-grid;
  place-items: center;
  width: var(--size-icon-sm);
  height: var(--size-icon-sm);
  color: var(--color-accent);
}

.option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.detail {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  line-height: var(--line-height-caption);
}

.empty {
  margin: 0;
  padding: var(--space-md);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.footer {
  display: flex;
  justify-content: space-between;
  gap: var(--space-md);
  margin-block-start: var(--space-xs);
  padding-block-start: var(--space-xs);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.clear {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-accent);
  font: inherit;
  cursor: pointer;
}

.clear:hover {
  text-decoration: underline;
}

@media (width < 56.25rem) {
  .control,
  .field[data-size="sm"] .control {
    min-height: var(--size-tap);
  }

  .popover {
    max-height: min(50dvh, 18rem);
  }

  .option {
    min-height: var(--size-tap);
    padding: var(--space-sm) var(--space-md);
  }

  .footer .clear {
    min-height: var(--size-tap);
  }
}
</style>
