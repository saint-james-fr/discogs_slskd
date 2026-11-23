<script setup lang="ts">
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { autoQuery, settingsQuery } from "@/app/queries";
import { commands, errorMessage, type AutoScopeDto, type StatusDto } from "@/shared/ipc";
import { releaseStatus } from "@/shared/release-status";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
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

const empty = (): AutoScopeDto => ({
  status: null,
  genre: null,
  style: null,
  decade: null,
  unknownDecade: false,
  letter: null,
  text: null,
});

/** The editor works on a copy until Save, so a half-typed filter never changes what a pass may start. */
const draft = ref<AutoScopeDto | null>(null);

watch(
  () => scope,
  () => {
    draft.value = null;
  },
);

const startEditing = () => {
  draft.value = scope === null ? empty() : { ...scope };
};

const save = useMutation({
  mutationFn: (next: AutoScopeDto) => commands.saveAutoScope(next),
  onSuccess: () => {
    draft.value = null;
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
    void client.invalidateQueries({ queryKey: autoQuery.queryKey });
  },
});

const statusLabel = (value: string) => {
  const known = STATUSES.find((status) => status === value);
  return known === undefined ? value : releaseStatus[known].label;
};

const summary = computed(() => {
  if (scope === null) {
    return "Every release in the collection.";
  }
  const status = scope.status === null ? null : statusLabel(scope.status);
  const parts = [
    status,
    scope.genre,
    scope.style,
    scope.decade === null ? null : `${String(scope.decade)}s`,
    scope.unknownDecade ? "unknown year" : null,
    scope.letter === null ? null : `letter ${scope.letter}`,
    scope.text,
  ].filter((part): part is string => part !== null && part !== "");
  return parts.length === 0 ? "No fields set." : `Filtered: ${parts.join(" · ")}`;
});

const error = computed(() => (save.error.value ? errorMessage(save.error.value) : undefined));
</script>

<template>
  <div class="scope">
    <template v-if="draft === null">
      <p class="summary">{{ summary }}</p>
      <div>
        <UiButton size="sm" @click="startEditing">Edit the filter</UiButton>
      </div>
    </template>
    <template v-else>
      <div class="fields">
        <UiSelect
          :model-value="draft.status ?? ''"
          label="Status"
          size="sm"
          :options="statusOptions"
          @update:model-value="(value) => (draft = { ...draft!, status: value || null })"
        />
        <UiTextField
          :model-value="draft.genre ?? ''"
          label="Genre"
          size="sm"
          placeholder="Any genre"
          @update:model-value="(value) => (draft = { ...draft!, genre: value || null })"
        />
        <UiTextField
          :model-value="draft.style ?? ''"
          label="Style"
          size="sm"
          placeholder="Any style"
          @update:model-value="(value) => (draft = { ...draft!, style: value || null })"
        />
        <UiTextField
          :model-value="draft.decade === null ? '' : String(draft.decade)"
          label="Decade (first year)"
          size="sm"
          placeholder="Any decade"
          @update:model-value="(value) => (draft = { ...draft!, decade: value ? Number(value) : null })"
        />
        <UiTextField
          :model-value="draft.letter ?? ''"
          label="First letter"
          size="sm"
          placeholder="A–Z or #"
          @update:model-value="(value) => (draft = { ...draft!, letter: value || null })"
        />
        <UiTextField
          :model-value="draft.text ?? ''"
          label="Search"
          size="sm"
          placeholder="Artist or title"
          @update:model-value="(value) => (draft = { ...draft!, text: value || null })"
        />
      </div>
      <UiCheckbox
        :model-value="draft.unknownDecade"
        label="Only releases with an unknown year"
        @update:model-value="(on) => (draft = { ...draft!, unknownDecade: on === true })"
      />
      <div class="actions">
        <UiButton variant="primary" size="sm" :busy="save.isPending.value" @click="save.mutate(draft)"
          >Save filter</UiButton
        >
        <UiButton size="sm" @click="draft = null">Cancel</UiButton>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<style scoped>
.scope {
  display: grid;
  gap: var(--space-md);
}

.summary {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
}

.fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-md);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

@media (width <= 640px) {
  .fields {
    grid-template-columns: 1fr;
  }
}
</style>
