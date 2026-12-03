<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { autoQuery, settingsQuery } from "@/app/queries";
import { commands, errorMessage, type AutoScopeDto, type DecadeDto, type StatusDto } from "@/shared/ipc";
import { releaseStatus } from "@/shared/release-status";
import UiMultiSelect, { type MultiSelectOption } from "@/shared/ui/UiMultiSelect.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

const { scope } = defineProps<{ scope: AutoScopeDto | null }>();

const client = useQueryClient();

const STATUSES = [
  "not_hunted",
  "hunting",
  "candidates_found",
  "transferring",
  "complete",
  "nothing_wanted",
  "no_tracks",
] as const satisfies readonly StatusDto[];

const statusOptions: SelectOption<string>[] = [
  { value: "", label: "Any status" },
  ...STATUSES.map((value) => ({ value, label: releaseStatus[value].label })),
];

const letterOptions: SelectOption<string>[] = [
  { value: "", label: "Any letter" },
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => ({ value: letter, label: letter })),
  { value: "#", label: "Other characters" },
];

/** The counts that make a picker useful: the same facet vocabulary the collection uses. */
const facets = useQuery({
  queryKey: ["auto-scope-facets"] as const,
  queryFn: () =>
    commands.listReleases({
      scope: null,
      status: null,
      incomplete: false,
      genre: null,
      style: null,
      decade: null,
      letter: null,
      text: null,
      sort: "artist",
      offset: 0,
      limit: 0,
    }),
});

const empty = (): AutoScopeDto => ({
  status: null,
  genres: [],
  styles: [],
  decade: null,
  unknownDecade: false,
  letter: null,
  text: null,
});

/** The editor works on a copy while it edits, then saves itself after a short pause. The fields are always on
 * screen; hiding them behind an "Edit" click made the page look like it had no filters at all. */
const draft = ref<AutoScopeDto>(empty());

const copy = (value: AutoScopeDto | null): AutoScopeDto =>
  value === null ? empty() : { ...value, genres: [...value.genres], styles: [...value.styles] };

watch(
  () => scope,
  (next) => {
    draft.value = copy(next);
  },
  { immediate: true },
);

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(copy(scope)));

const save = useMutation({
  mutationFn: (next: AutoScopeDto) => commands.saveAutoScope(next),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
    void client.invalidateQueries({ queryKey: autoQuery.queryKey });
  },
});

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** There is no Save button: a filter change settles, then the scope saves itself. */
function queueSave() {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    if (dirty.value) {
      save.mutate({
        ...draft.value,
        genres: [...draft.value.genres],
        styles: [...draft.value.styles],
      });
    }
  }, 350);
}

watch(
  draft,
  () => {
    if (dirty.value) {
      queueSave();
    }
  },
  { deep: true },
);

onBeforeUnmount(() => {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
  }
  if (dirty.value) {
    save.mutate({
      ...draft.value,
      genres: [...draft.value.genres],
      styles: [...draft.value.styles],
    });
  }
});

const genreOptions = computed((): MultiSelectOption[] =>
  (facets.data.value?.facets.genres ?? []).map(({ value, count }) => ({
    value,
    label: value,
    detail: String(count),
  })),
);

const styleOptions = computed((): MultiSelectOption[] =>
  (facets.data.value?.facets.styles ?? []).map(({ value, count }) => ({
    value,
    label: value,
    detail: String(count),
  })),
);

const decadeValue = (decade: number | null, unknown: boolean) => {
  if (unknown) {
    return "unknown";
  }
  return decade === null ? "" : String(decade);
};

const facetDecadeValue = (decade: DecadeDto) =>
  decade.kind === "unknown" ? "unknown" : String(decade.start);

const decadeOptions = computed((): SelectOption<string>[] => {
  const values = new Map<string, string>();
  values.set("", "Any decade");
  for (const { value, count } of facets.data.value?.facets.decades ?? []) {
    values.set(
      facetDecadeValue(value),
      value.kind === "unknown"
        ? `Unknown year (${String(count)})`
        : `${String(value.start)}s (${String(count)})`,
    );
  }
  if (!values.has("unknown")) {
    values.set("unknown", "Unknown year");
  }
  const current = decadeValue(draft.value.decade, draft.value.unknownDecade);
  if (current !== "" && !values.has(current)) {
    values.set(current, `${current}s`);
  }
  return [...values].map(([value, label]) => ({ value, label }));
});

const setDecade = (value: string) => {
  if (value === "") {
    draft.value = { ...draft.value, decade: null, unknownDecade: false };
  } else if (value === "unknown") {
    draft.value = { ...draft.value, decade: null, unknownDecade: true };
  } else {
    draft.value = { ...draft.value, decade: Number(value), unknownDecade: false };
  }
};

const summary = computed(() => {
  if (scope === null) {
    return "Every release in the collection.";
  }
  const status = scope.status === null ? null : statusLabel(scope.status);
  const decade = scope.unknownDecade
    ? "unknown year"
    : scope.decade === null
      ? null
      : `${String(scope.decade)}s`;
  const parts = [
    status,
    scope.genres.join(", ") || null,
    scope.styles.join(", ") || null,
    decade,
    scope.letter === null ? null : `letter ${scope.letter}`,
    scope.text,
  ].filter((part): part is string => part !== null && part !== "");
  return parts.length === 0 ? "Every release in the collection." : `Filtered: ${parts.join(" · ")}`;
});

const statusLabel = (value: string) => {
  const known = STATUSES.find((status) => status === value);
  return known === undefined ? value : releaseStatus[known].label;
};

const error = computed(() => (save.error.value ? errorMessage(save.error.value) : undefined));
</script>

<template>
  <div class="scope">
    <p class="summary">{{ summary }}</p>
    <div class="fields">
      <UiSelect
        :model-value="draft.status ?? ''"
        label="Status"
        :options="statusOptions"
        :active="draft.status !== null"
        @update:model-value="(value) => (draft = { ...draft, status: value || null })"
      />
      <UiMultiSelect
        :model-value="draft.genres"
        label="Genre"
        placeholder="Any genre"
        :options="genreOptions"
        @update:model-value="(values) => (draft = { ...draft, genres: values })"
      />
      <UiMultiSelect
        :model-value="draft.styles"
        label="Style"
        placeholder="Any style"
        :options="styleOptions"
        @update:model-value="(values) => (draft = { ...draft, styles: values })"
      />
      <UiSelect
        :model-value="decadeValue(draft.decade, draft.unknownDecade)"
        label="Decade"
        :options="decadeOptions"
        :active="decadeValue(draft.decade, draft.unknownDecade) !== ''"
        @update:model-value="setDecade"
      />
      <UiSelect
        :model-value="draft.letter ?? ''"
        label="First letter"
        :options="letterOptions"
        :active="draft.letter !== null"
        @update:model-value="(value) => (draft = { ...draft, letter: value || null })"
      />
      <UiTextField
        :model-value="draft.text ?? ''"
        label="Search"
        placeholder="Artist or title"
        @update:model-value="(value) => (draft = { ...draft, text: value || null })"
      />
    </div>
    <p class="auto-save" role="status">
      {{ dirty || save.isPending.value ? "Saving…" : "Saved automatically" }}
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.scope {
  display: grid;
  gap: var(--space-md);
}

.summary {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: var(--space-md);
}

.auto-save {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

@media (width <= 900px) {
  .fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (width <= 640px) {
  .fields {
    grid-template-columns: 1fr;
  }
}
</style>
