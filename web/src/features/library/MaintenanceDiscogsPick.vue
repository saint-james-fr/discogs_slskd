<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { commands, type MatchDto } from "@/shared/ipc";
import UiCover from "@/shared/ui/UiCover.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

/**
 * The release title field, with Discogs under it.
 *
 * Linking is opt-in and happens only on the release title: the artist makes it more precise (Discogs matches
 * "Broadcast Tender Buttons" better than "tender"), and a track field has no business listing releases. Picking a hit
 * is never required — the typed words are a valid search on their own.
 */
const props = defineProps<{
  modelValue: string;
  /** What the artist field says, so the lookup is "artist title" rather than the title alone. */
  artist: string;
  /** The link already chosen. While one is set, the list stays closed: the user is not searching for another. */
  selected: MatchDto | null;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  select: [match: MatchDto];
}>();

const wrapper = ref<HTMLElement | null>(null);
const focused = ref(false);
const active = ref(-1);

/** The text in the field. Typing is echoed up; picking a hit is not, or it would look like the user edited it. */
const draft = ref(props.modelValue);
watch(
  () => props.modelValue,
  (value) => {
    draft.value = value;
  },
);

const term = computed(() =>
  [props.artist.trim(), draft.value.trim()].filter((part) => part !== "").join(" "),
);

/** Small pause so a lookup runs once the user stops typing, not once per letter. */
const debounced = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  term,
  (value) => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      debounced.value = value;
    }, 250);
  },
  { immediate: true },
);

const canLookup = computed(() => !props.disabled && props.selected === null && debounced.value.length >= 2);

const matches = useQuery({
  queryKey: computed(() => ["maintenance-orphan-discogs", debounced.value] as const),
  queryFn: () => commands.searchDiscogs(debounced.value, 6),
  enabled: canLookup,
  staleTime: 60_000,
  retry: false,
});

const hits = computed(() => matches.data.value ?? []);
const open = computed(() => focused.value && props.selected === null && hits.value.length > 0);

const line = (match: MatchDto): string =>
  [match.year === null ? null : String(match.year), match.label, match.catalogNumber, match.format]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");

const choose = (match: MatchDto) => {
  draft.value = match.title;
  active.value = -1;
  focused.value = false;
  emit("select", match);
};

const onInput = (value: string) => {
  draft.value = value;
  active.value = -1;
  emit("update:modelValue", value);
};

const onKeydown = (event: KeyboardEvent) => {
  switch (event.key) {
    case "ArrowDown":
      if (!open.value) {
        return;
      }
      event.preventDefault();
      active.value = (active.value + 1) % hits.value.length;
      break;
    case "ArrowUp":
      if (!open.value) {
        return;
      }
      event.preventDefault();
      active.value = active.value <= 0 ? hits.value.length - 1 : active.value - 1;
      break;
    case "Enter": {
      const hit = hits.value[active.value];
      if (open.value && hit !== undefined) {
        event.preventDefault();
        choose(hit);
      }
      break;
    }
    case "Escape":
      focused.value = false;
      active.value = -1;
      break;
    default:
      break;
  }
};

const onFocusOut = (event: FocusEvent) => {
  const next = event.relatedTarget;
  if (next instanceof Node && wrapper.value?.contains(next) === true) {
    return;
  }
  focused.value = false;
};
</script>

<template>
  <div ref="wrapper" class="link-field" @focusout="onFocusOut">
    <UiTextField
      :model-value="draft"
      type="text"
      icon="album"
      size="sm"
      label="Release title"
      hide-label
      placeholder="Release title"
      :disabled="disabled"
      autocomplete="off"
      @update:model-value="onInput"
      @focus="focused = true"
      @keydown="onKeydown"
    />
    <ul v-if="open" class="matches" role="listbox" aria-label="Discogs releases">
      <li
        v-for="(match, index) in hits"
        :key="match.discogs"
        class="match"
        role="option"
        :aria-selected="index === active"
        :data-active="index === active ? 'true' : undefined"
        @mousedown.prevent="choose(match)"
      >
        <UiCover :url="match.thumbUrl" size="sm" />
        <span class="main">
          <span class="name">{{ match.artist }} — {{ match.title }}</span>
          <span v-if="line(match)" class="meta">{{ line(match) }}</span>
        </span>
        <span v-if="match.format" class="format">{{ match.format }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
/* The field and its list travel together: the dropdown is placed against the field, not the row. */
.link-field {
  position: relative;
  min-width: 0;
}

.matches {
  position: absolute;
  inset-inline: 0;
  inset-block-start: calc(100% + var(--space-2xs));
  z-index: var(--z-overlay);
  display: grid;
  gap: var(--space-2xs);
  max-height: 22rem;
  margin: 0;
  padding: var(--space-2xs);
  overflow-y: auto;
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.match {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.match[data-active] {
  background-color: var(--color-panel-2);
}

.main {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.name,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name {
  font-size: var(--font-size-callout);
}

.meta,
.format {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

.format {
  white-space: nowrap;
}
</style>
