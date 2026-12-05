<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { discogsMatchLine } from "@/shared/discogs-match-line";
import { commands, type MatchDto } from "@/shared/ipc";
import UiChoiceCard from "@/shared/ui/UiChoiceCard.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

/**
 * Orphan map: Discogs typeahead on the release title. Hits and the pick are choice cards;
 * typing again and picking replaces the selection.
 */
const props = defineProps<{
  modelValue: string;
  artist: string;
  selected: MatchDto | null;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  select: [match: MatchDto];
}>();

const wrapper = ref<HTMLElement | null>(null);
const active = ref(-1);
/** Hide the list after a pick until the user types again. */
const suppress = ref(false);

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

const canLookup = computed(() => !props.disabled && debounced.value.length >= 2);

const matches = useQuery({
  queryKey: computed(() => ["maintenance-orphan-discogs", debounced.value] as const),
  queryFn: () => commands.searchDiscogs(debounced.value, 6),
  enabled: canLookup,
  staleTime: 60_000,
  retry: false,
});

const hits = computed(() => matches.data.value ?? []);
const open = computed(() => !suppress.value && hits.value.length > 0);

const choose = (match: MatchDto) => {
  draft.value = match.title;
  active.value = -1;
  suppress.value = true;
  emit("select", match);
};

const onInput = (value: string) => {
  draft.value = value;
  active.value = -1;
  suppress.value = false;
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
      suppress.value = true;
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
  suppress.value = true;
};
</script>

<template>
  <div class="link-field" @focusout="onFocusOut">
    <div ref="wrapper" class="field">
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
        @keydown="onKeydown"
      />
      <ul v-if="open" class="matches" role="listbox" aria-label="Discogs releases">
        <li v-for="(match, index) in hits" :key="match.discogs" class="match-item" role="presentation">
          <UiChoiceCard
            role="option"
            :title="`${match.artist} — ${match.title}`"
            :meta="discogsMatchLine(match) || undefined"
            :selected="index === active || selected?.discogs === match.discogs"
            :aria-selected="index === active"
            @select="choose(match)"
            @mousedown.prevent
          >
            <template #leading>
              <UiCover :url="match.thumbUrl" size="sm" />
            </template>
          </UiChoiceCard>
        </li>
      </ul>
    </div>
    <UiChoiceCard
      v-if="selected && !open"
      :title="`${selected.artist} — ${selected.title}`"
      :meta="discogsMatchLine(selected) || undefined"
      selected
    >
      <template #leading>
        <UiCover :url="selected.thumbUrl" size="sm" />
      </template>
    </UiChoiceCard>
  </div>
</template>

<style scoped>
.link-field {
  display: grid;
  gap: var(--space-sm);
  min-width: 0;
}

.field {
  position: relative;
  min-width: 0;
}

.matches {
  position: absolute;
  inset-inline: 0;
  inset-block-start: calc(100% + var(--space-2xs));
  z-index: var(--z-overlay);
  display: grid;
  gap: var(--space-xs);
  max-height: 22rem;
  margin: 0;
  padding: var(--space-xs);
  overflow-y: auto;
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
  list-style: none;
}

.match-item {
  margin: 0;
  padding: 0;
}
</style>
